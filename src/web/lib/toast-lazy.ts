/** Dynamic toast helpers so initial public/app pages never pull sonner into the entry chunk. */
type ToastOpts = { id?: string; description?: string; duration?: number; action?: { label: string; onClick: () => void } };
export const toastMessage = (message: string, opts?: ToastOpts) => void import("sonner").then((m) => m.toast(message, opts));
export const toastError = (message: string) => void import("sonner").then((m) => m.toast.error(message));
export const toastSuccess = (message: string, opts?: ToastOpts) => void import("sonner").then((m) => m.toast.success(message, opts));
