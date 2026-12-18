import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Textarea } from "@/web/components/ui/input";

export function VoiceInput({ disabled, onText, room }: { disabled: boolean; onText: (text: string) => void; room: number }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" variant="ghost" disabled={disabled || room < 1} onClick={() => setOpen(true)}>Voice</Button>
    {open && <Recorder room={room} onText={onText} close={() => setOpen(false)} />}
  </>;
}

function Recorder({ room, onText, close }: { room: number; onText: (text: string) => void; close: () => void }) {
  const [provider, setProvider] = useState("");
  const [error, setError] = useState("");
  const [clip, setClip] = useState<Blob>();
  const [url, setUrl] = useState("");
  const [text, setText] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    void api.get<{ provider: string }>("/ask/voice").then(r => { if (!ctrl.signal.aborted) setProvider(r.provider); })
      .catch(e => { if (!ctrl.signal.aborted) setError(errorMessage(e)); });
    const stop = () => { if (recorder.current?.state === "recording") recorder.current.stop(); };
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", stop);
    return () => {
      ctrl.abort();
      stop();
      recorder.current?.stream.getTracks().forEach(t => t.stop());
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", stop);
    };
  }, []);
  useEffect(() => {
    if (!clip) return;
    const src = URL.createObjectURL(clip);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [clip]);
  const record = async () => {
    setBusy(true);
    setError("");
    let stream: MediaStream | undefined;
    const signal = abort.current!.signal;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted || document.hidden) { stream.getTracks().forEach(t => t.stop()); return; }
      const rec = new MediaRecorder(stream);
      recorder.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.start();
      setRecording(true);
      const timer = window.setTimeout(() => { if (rec.state === "recording") rec.stop(); }, 60000);
      rec.onstop = () => {
        clearTimeout(timer);
        rec.stream.getTracks().forEach(t => t.stop());
        if (signal.aborted) return;
        setRecording(false);
        setClip(new Blob(chunks, { type: rec.mimeType || chunks[0]?.type || "audio/webm" }));
      };
    } catch {
      stream?.getTracks().forEach(t => t.stop());
      setError("Microphone unavailable. Check permission or choose an audio file.");
    } finally { setBusy(false); }
  };
  const transcribe = async () => {
    if (!clip || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/ask/voice?provider=" + encodeURIComponent(provider), {
        method: "PUT", headers: { "content-type": clip.type, "x-multies-upload": "1" },
        body: clip, credentials: "same-origin", signal: abort.current?.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.text) throw new Error(data.error?.message || "Unable to transcribe this recording.");
      setText(data.text);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <Dialog open onClose={close} title="Voice input"
    description="Recording stops after one minute. Review your audio before transcription. Adding text leaves your question unsent."
    footer={<>
      <Button variant="ghost" onClick={close}>Cancel</Button>
      {text !== undefined ? <Button disabled={!text.trim() || text.trim().length > room} onClick={() => { onText(text.trim()); close(); }}>Add to question</Button>
        : clip && <Button disabled={!clip.size || clip.size > 5242880} loading={busy} onClick={() => void transcribe()}>Transcribe with {provider}</Button>}
    </>}>
    <div className="space-y-3">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!provider && !error && <p role="status">Checking your transcription provider…</p>}
      {provider && <p className="text-sm text-muted">Transcription sends this clip to {provider} using your workspace key. Provider charges may apply.</p>}
      {text !== undefined ? <>
        <Textarea aria-label="Edit transcript" rows={6} value={text} onChange={e => setText(e.target.value)} />
        <p role="status">{text.trim().length} of {room} characters available</p>
      </> : clip ? <>
        <audio controls className="w-full" aria-label="Review recording" src={url} />
        {(!clip.size || clip.size > 5242880) && <p role="alert">Choose a nonempty clip up to 5 MB.</p>}
        <Button variant="ghost" disabled={busy} onClick={() => { setClip(undefined); setError(""); }}>Discard clip</Button>
      </> : provider && (recording ?
        <Button onClick={() => recorder.current?.stop()}>Stop recording</Button> :
        <>
          {typeof MediaRecorder !== "undefined" && navigator.mediaDevices && <Button loading={busy} onClick={() => void record()}>Start recording</Button>}
          <input type="file" className="block max-w-full text-sm" aria-label="Choose audio file" accept="audio/*" disabled={busy} onChange={e => setClip(e.target.files?.[0])} />
        </>)}
    </div>
  </Dialog>;
}
