// Any other error while a page renders. "Försök igen" re-renders.
import type { ErrorProps } from "northstack";

export default function ErrorPage({ error, retry }: ErrorProps) {
  return (
    <div className="state">
      <h2>Något gick fel</h2>
      <p className="muted">{error.message}</p>
      <button className="btn" onClick={retry}>Försök igen</button>
    </div>
  );
}
