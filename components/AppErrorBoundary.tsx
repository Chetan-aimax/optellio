import React from "react";

type Props = { children: React.ReactNode };
type State = { hasError: boolean };

// A failed lazy screen or a malformed remote record should never leave the
// webview as a blank page with no way back.
export class AppErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("OPTILLIO screen error", error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <main className="min-h-[100dvh] bg-slate-50 flex items-center justify-center p-6 text-center">
        <section className="max-w-sm rounded-[28px] border border-slate-200 bg-white p-7 shadow-sm">
          <p className="text-sm font-black uppercase tracking-widest text-slate-900">Unable to open this screen</p>
          <p className="mt-3 text-sm text-slate-500">Your data is safe. Reload the app to continue.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-6 rounded-2xl bg-[#1e3a8a] px-5 py-3 text-xs font-black uppercase tracking-widest text-white"
          >
            Reload app
          </button>
        </section>
      </main>
    );
  }
}
