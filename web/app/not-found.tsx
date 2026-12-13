// Unknown URLs, and saved analyses that do not exist.
export default function NotFound() {
  return (
    <div className="state">
      <title>Sidan finns inte · Soltak</title>
      <h2>Sidan finns inte</h2>
      <p className="muted">Länken kan vara felskriven, eller så har analysen tagits bort.</p>
      <a className="btn" href="/">Till startsidan</a>
    </div>
  );
}
