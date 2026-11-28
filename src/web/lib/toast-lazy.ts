/** Dynamic toast helpers so initial public/auth pages never pull sonner into the entry chunk. */
export const toastError = (message: string) => void import("sonner").then((m) => m.toast.error(message));
export const toastSuccess = (message: string, opts?: { id?: string; description?: string; duration?: number }) => void import("sonner").then((m) => m.toast.success(message, opts));
