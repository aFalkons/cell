// Se una schermata si rompe mentre si disegna, React smonterebbe tutto: pagina bianca, senza un perché (è
// successo sull'iPad con Temporal). Qui si ferma l'errore, si mostra cosa è successo con Ricarica e Riprova, e
// lo si manda al log dell'hub (/api/client-log), come fa il diagnostico di index.html.
import { Component, type ReactNode } from "react";

export function reportError(where: string, e: unknown, extra = "") {
  const err = e instanceof Error ? e : new Error(String(e));
  try {
    void fetch("/api/client-log", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({ kind: "react", where, msg: `${err.name}: ${err.message}`, stack: (err.stack ?? "").slice(0, 600), extra: extra.slice(0, 400), ua: navigator.userAgent }),
    }).catch(() => {});
  } catch {
    /* il log è un di più */
  }
}

type Props = { where: string; children: ReactNode; overlay?: boolean };

export class Crash extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    reportError(this.props.where, error, info.componentStack ?? "");
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={`crash${this.props.overlay ? " overlay" : ""}`} role="alert">
        <b>Qualcosa si è rotto</b>
        <span>{this.props.where}: l'errore è già nel log del Mac.</span>
        <code>{`${error.name}: ${error.message}`}</code>
        <span className="crash-actions">
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Riprova
          </button>
          <button className="btn primary" onClick={() => location.reload()}>
            Ricarica
          </button>
        </span>
      </div>
    );
  }
}
