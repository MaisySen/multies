import { Alert, Platform } from "react-native";

/** Cross-platform alert (uses native Alert.alert on iOS/Android and browser alert on Expo Web). */
export function showAlert(title: string, message?: string) {
  if (Platform.OS === "web") {
    globalThis.alert?.(message ? `${title}\n${message}` : title);
    return;
  }
  Alert.alert(title, message);
}

/** Cross-platform confirmation dialog (uses native Alert.alert on iOS/Android and window.confirm on Expo Web). */
export function confirmAction(
  title: string,
  message: string,
  confirmLabel: string,
  onConfirm: () => void,
  destructive = false,
  cancelLabel = "Cancel",
) {
  if (Platform.OS === "web") {
    const ok = typeof globalThis.confirm === "function" ? globalThis.confirm(`${title}\n\n${message}`) : true;
    if (ok) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: cancelLabel, style: "cancel" },
    { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);
}
