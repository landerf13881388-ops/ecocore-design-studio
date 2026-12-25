import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, RefreshCw, RotateCcw } from 'lucide-react';
import { getDictionary } from './i18n';
import { isRtlLanguage, readStudioPreferences, resetStudioPreferences } from './studio-preferences';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly errorMessage: string;
  readonly errorStack: string;
  readonly copied: boolean;
}

export class StudioErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    errorStack: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error.message || String(error),
      errorStack: error.stack ?? '',
      copied: false,
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details are presented cleanly inside the recovery UI without leaking to external services.
  }

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  private readonly handleResetUi = (): void => {
    try {
      resetStudioPreferences();
    } catch {
      // Ignore storage failures.
    }
    window.location.reload();
  };

  private readonly handleCopy = (): void => {
    const details = `${this.state.errorMessage}\n\n${this.state.errorStack}`.trim();
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(details).then(() => {
        this.setState({ copied: true });
      });
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const prefs = readStudioPreferences();
    const isRtl = isRtlLanguage(prefs.language);
    const t = getDictionary(prefs.language);

    return (
      <div
        className={`studio-error-screen${isRtl ? ' is-rtl' : ''}`}
        dir={isRtl ? 'rtl' : 'ltr'}
        role="alert"
        data-testid="studio-error-boundary"
      >
        <div className="studio-error-card">
          <div className="studio-error-head">
            <span className="studio-error-icon" aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <div className="studio-error-copy">
              <span className="studio-error-eyebrow">{t.errorBoundary.eyebrow}</span>
              <h1 className="studio-error-title">{t.errorBoundary.title}</h1>
            </div>
          </div>

          <p className="studio-error-desc">{t.errorBoundary.desc}</p>

          <details className="studio-error-details">
            <summary>{t.errorBoundary.detailsLabel}</summary>
            <pre className="studio-error-pre" dir="ltr">
              {this.state.errorMessage}
              {this.state.errorStack ? `\n\n${this.state.errorStack}` : ''}
            </pre>
          </details>

          <div className="studio-error-actions">
            <button
              type="button"
              className="about-updates-btn is-primary"
              onClick={this.handleReload}
              data-testid="error-boundary-reload"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>{t.errorBoundary.reloadBtn}</span>
            </button>
            <button
              type="button"
              className="about-updates-btn"
              onClick={this.handleResetUi}
              data-testid="error-boundary-reset-ui"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>{t.errorBoundary.resetUiBtn}</span>
            </button>
            <button
              type="button"
              className="about-updates-link"
              onClick={this.handleCopy}
            >
              {this.state.copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{this.state.copied ? t.errorBoundary.copiedBtn : t.errorBoundary.copyDetailsBtn}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
