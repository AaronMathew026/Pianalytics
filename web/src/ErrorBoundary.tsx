import { TriangleAlert } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { Empty } from './ui';

/** A fault in one screen leaves the rest of the app usable, and says what happened. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <Empty
          icon={TriangleAlert}
          title="This screen stopped working"
          action={
            <div className="row wrap">
              <button type="button" className="btn primary" onClick={() => window.location.reload()}>
                Reload
              </button>
              <a className="btn" href="#/">
                Go to Today
              </a>
            </div>
          }
        >
          What you have practised is saved. The fault was: {this.state.error.message}
        </Empty>
      </div>
    );
  }
}
