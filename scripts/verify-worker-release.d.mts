export interface WorkerReleaseArtifact {
  /** The directory submitted to the Worker asset uploader. */
  dir: string;
  /** The trusted sidecar outside the upload directory. */
  seal: string;
}
export interface BuildWorkerRelease extends WorkerReleaseArtifact {
  release: string;
  pages: { shell: string; [variant: string]: unknown };
}
export interface VerifyWorkerRelease extends WorkerReleaseArtifact {
  release?: string;
  previous?: string;
}
export interface WorkerReleaseSummary {
  release: string;
  boot: number;
  files: number;
}
export function sealWorkerRelease(input: BuildWorkerRelease): WorkerReleaseSummary;
export function verifyWorkerRelease(input: VerifyWorkerRelease): WorkerReleaseSummary & { carried: number; previousFiles: number };
