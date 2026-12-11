import { Loader2 } from 'lucide-react';
import { Component, Suspense, type ReactNode } from 'react';

/** Shows that a view is loading, and keeps the rest of the window alive when it cannot be shown */
export class LoadBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="dl-center-state">
          <h3>This view could not be shown</h3>
          <p>
            If DiffLoom was just updated, reload the window to use the new version.
            <br />
            {this.state.error.message}
          </p>
        </div>
      );
    }
    return (
      <Suspense
        fallback={
          <div className="dl-center-state" role="status" aria-label="Loading">
            <Loader2 size={18} className="dl-spin" />
          </div>
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}
