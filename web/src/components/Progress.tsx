/** A single segmented bar with a labelled legend (identity never by colour alone). */
export type Seg = { label: string; n: number; color: string };

export default function Progress({ segs, total }: { segs: Seg[]; total: number }) {
  const sum = total || segs.reduce((a, s) => a + s.n, 0);
  return (
    <div>
      <div className="bar" role="img" aria-label={segs.map((s) => `${s.label} ${s.n}`).join(', ')}>
        {segs.filter((s) => s.n > 0).map((s) => (
          <div key={s.label} title={`${s.label}: ${s.n}`} style={{ width: `${(s.n / Math.max(sum, 1)) * 100}%`, background: s.color }} />
        ))}
      </div>
      <div className="legend">
        {segs.map((s) => (
          <span key={s.label}><span className="dot" style={{ background: s.color }} />{s.label} <b>{s.n.toLocaleString('en-IN')}</b>
            {sum > 0 && <> ({Math.round((s.n / sum) * 100)}%)</>}</span>
        ))}
      </div>
    </div>
  );
}
