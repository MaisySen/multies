/**
 * English for Meeting recording and video recording. It ships with those pages (they import this module), not with the app's first load (perf-r40
 * holds My Work's first load under 300 KB). Add a key here first, then its Nepali and Hindi in w3/ne.ts and w3/hi.ts.
 */
import { addEnglish } from "../index";

export const enMeetingRec = {
  "meetingrec.discard": "Discard",
  "meetingrec.discard_confirm": "Tap again to discard",
  "meetingrec.done": "Done",
  "meetingrec.download_hint": "Save video downloads it to this phone.",
  "meetingrec.ios_too_old": "Recording needs iOS 14.5 or later in Safari.",
  "meetingrec.part_saved": "Part saved at {size}",
  "meetingrec.part_saved_hint": "Recording carries on in a new part. Tap Save video on each part to keep it.",
  "meetingrec.part_warn": "The video is {size} so far",
  "meetingrec.part_warn_hint": "This phone keeps it in memory. Save this part now and recording carries on in a new part.",
  "meetingrec.paused_away": "Recording paused while the call was off screen. What was recorded is kept. Tap Resume to carry on.",
  "meetingrec.paused_away_title": "Recording paused",
  "meetingrec.phone_hint": "The video is kept on this phone while you record. When you stop, tap Save video to keep it in Files, Photos or your gallery. Keep the call on screen while you record.",
  "meetingrec.phone_unsupported": "This browser can't record video. Use the latest Safari on iPhone or Chrome on Android. You can still record audio and a transcript.",
  "meetingrec.ready_region": "Videos ready to save",
  "meetingrec.ready_title": "Video ready to save",
  "meetingrec.save_again": "Save again",
  "meetingrec.save_chat": "Save chat",
  "meetingrec.save_chat_transcript": "Save chat and transcript",
  "meetingrec.save_part": "Save this part",
  "meetingrec.save_transcript": "Save transcript",
  "meetingrec.save_video": "Save video",
  "meetingrec.saved_hint": "You can save it again, or tap Done to free up memory.",
  "meetingrec.saved_title": "Video saved",
  "meetingrec.share_failed": "The share options didn't open. Tap Save video again to download it instead.",
  "meetingrec.share_hint": "Save video opens your phone's share options, such as Save to Files or Save video.",
  "meetingrec.stopped_away": "Recording stopped when the call went off screen. What was recorded is ready to save.",
  "meetingrec.transcript_on_page": "The transcript is under Recording and transcript on the meeting page.",
  "meetingrec.transcript_ready": "Transcript ready",
  "meetingrec.transcript_ready_hint": "Tap Save transcript next to the video.",
  "meetingrec.video_ready": "Video ready, {size}",
} as const;

addEnglish(enMeetingRec);
