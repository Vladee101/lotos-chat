import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

// Локальная ошибка рендера не должна оставлять белый экран: показываем заглушку с перезагрузкой.
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Ошибка интерфейса', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <div className="app-loading">
      <div className="error-boundary" role="alert">
        <div className="empty-symbol">!</div>
        <strong>Произошла ошибка интерфейса</strong>
        <p>Перезагрузите страницу, чтобы продолжить работу. История чатов сохранена на сервере.</p>
        <button className="button button-primary" onClick={() => window.location.reload()}>Перезагрузить</button>
      </div>
    </div>;
  }
}