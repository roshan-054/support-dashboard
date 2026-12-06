/** Simple horizontal bars (count per value). Click a value to filter by it. */
export default function BarList({ rows, money = false, onPick }: { rows: { k: string; n: number; amount?: number }[]; money?: boolean; onPick?: (k: string) => void }) {
  if (!rows.length) return <p className="sub">Nothing to show.</p>;
  const max = Math.max(...rows.map((r) => r.n), 1);
  const total = rows.reduce((a, r) => a + r.n, 0);
  return (
    <table className="barlist">
      <tbody>
        {rows.map((r) => (
          <tr key={r.k}>
            <td style={{ width: '38%' }}>{onPick ? <a href="#" onClick={(e) => { e.preventDefault(); onPick(r.k); }}>{r.k}</a> : r.k}</td>
            <td><div className="hbar" style={{ width: `${Math.max(2, (r.n / max) * 100)}%` }} /></td>
            <td className="n" style={{ width: 70 }}>{r.n.toLocaleString('en-IN')}</td>
            <td className="n sub" style={{ width: 50, margin: 0 }}>{Math.round((r.n / total) * 100)}%</td>
            {money && <td className="n" style={{ width: 100 }}>₹{Math.round(r.amount ?? 0).toLocaleString('en-IN')}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
