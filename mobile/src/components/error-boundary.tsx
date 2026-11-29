import { Component, type ErrorInfo, type ReactNode } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { Button, EmptyState } from "@/components/ui";
import { reportCapturedError } from "@/lib/ota/provider";
import { tr } from "@/i18n";
import { colors, space } from "@/theme";

type Props = {
  screen: string;
  children: ReactNode;
  fallbackRoute?: "/inbox" | "/today";
};

type State = { error: Error | null };

function canGoBack(): boolean {
  try { return typeof router.canGoBack === "function" ? router.canGoBack() : false; } catch { return false; }
}

/**
 * Catches React render errors in Mail and at the navigator root so an unexpected shape or view fault
 * never kills the app natively, and flushes the error + stack trace to Sentry right away.
 */
export class ScreenErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    reportCapturedError(error, {
      screen: this.props.screen,
      componentStack: (info.componentStack ?? "").slice(0, 1000),
    });
  }

  private reset = () => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const goBack = () => {
      this.reset();
      if (canGoBack()) router.back();
      else router.replace((this.props.fallbackRoute ?? "/today") as never);
    };
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center" }} testID={`error-boundary-${this.props.screen}`}>
        <EmptyState
          icon="alert-circle"
          title={tr("m.more.something_went_wrong_try_again")}
          body={tr("m.common.check_your_connection_and_try_again")}
          action={(
            <View style={{ gap: space.sm }}>
              <Button label={tr("m.common.retry")} variant="secondary" onPress={this.reset} testID="error-boundary-retry" />
              {this.props.screen !== "inbox" && this.props.screen !== "app" ? (
                <Button
                  label={tr(canGoBack() ? "m.common.back" : this.props.fallbackRoute === "/inbox" ? "m.inbox.back_to_inbox" : "m.common.today")}
                  variant="ghost"
                  onPress={goBack}
                  testID="error-boundary-back"
                />
              ) : null}
            </View>
          )}
        />
      </View>
    );
  }
}

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <ScreenErrorBoundary screen="app">{children}</ScreenErrorBoundary>;
}
