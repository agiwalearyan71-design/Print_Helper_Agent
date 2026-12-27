import { useEffect, useRef, useState } from 'react';
import { FileText, Printer, ShieldCheck } from 'lucide-react';
import { countPDF, printCounts } from './printOptions';
type Shop = { name: string; code: string; accepting: boolean };
const base = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, '') || '';
export function CustomerPortal() {
  const code = new URLSearchParams(window.location.search).get('shop') || '';
  const [shop, setShop] = useState<Shop | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [fileName, setFileName] = useState(''),
    [pages, setPages] = useState(0),
    [copies, setCopies] = useState(1),
    [paper, setPaper] = useState('A4'),
    [colour, setColour] = useState('bw'),
    [duplex, setDuplex] = useState(false),
    [checking, setChecking] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    const ctrl = new AbortController();
    if (!/^CAFE-[A-Fa-f0-9]{16}$/.test(code)) {
      setError('This shop link is invalid.');
      setLoading(false);
      return;
    }
    fetch(base + '/api/v1/public/shops/' + encodeURIComponent(code), {
      signal: ctrl.signal,
      cache: 'no-store',
      credentials: 'omit',
    })
      .then(async (r) => {
        if (!r.ok) throw Error('This shop is unavailable.');
        return r.json() as Promise<Shop>;
      })
      .then((s) => {
        if (!ctrl.signal.aborted) setShop(s);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [code]);
  const counts =
    pages && Number.isInteger(copies) && copies >= 1 && copies <= 100
      ? printCounts(pages, copies, duplex)
      : null;
  return (
    <main className="min-h-screen bg-canvas px-4 py-8">
      <div className="mx-auto max-w-xl space-y-4">
        <header className="flex items-center gap-3">
          <span className="grid size-12 rounded-panel bg-forest text-mint place-items-center">
            <Printer />
          </span>
          <div>
            <p className="font-heading font-extrabold">RN Automation</p>
            <p className="muted">Customer print page</p>
          </div>
        </header>
        <section className="panel p-5">
          <h1 className="text-2xl">
            {loading ? 'Finding shop…' : (shop?.name ?? 'Shop unavailable')}
          </h1>
          {shop && <p className="muted">{shop.code}</p>}
          {error && (
            <p className="text-red-700 mt-3" role="alert">
              {error}
            </p>
          )}
          {shop && !shop.accepting && (
            <p className="mt-3 muted">This shop has paused new orders.</p>
          )}
          {shop?.accepting && (
            <>
              <p className="muted mt-3">
                Prepare your PDF and print settings. This preview does not upload files or place
                orders.
              </p>
              <label className="block mt-5 border border-dashed border-field-line rounded-panel p-4">
                <FileText className="text-primary mb-2" aria-hidden="true" />
                <span className="font-bold">Select PDF (up to 10 MB)</span>
                <input
                  className="mt-3 block w-full"
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    const id = ++sequence.current;
                    setPages(0);
                    setError('');
                    setFileName('');
                    if (!f) {
                      setChecking(false);
                      return;
                    }
                    setChecking(true);
                    try {
                      const total = await countPDF(f);
                      if (id === sequence.current) {
                        setFileName(f.name);
                        setPages(total);
                      }
                    } catch {
                      if (id === sequence.current)
                        setError(
                          'Cannot read this PDF. Choose an unencrypted PDF with 1–500 pages, under 10 MB.',
                        );
                    } finally {
                      if (id === sequence.current) setChecking(false);
                    }
                  }}
                />
                {checking && (
                  <p role="status" className="muted mt-2">
                    Reading PDF…
                  </p>
                )}
                {fileName && (
                  <p className="muted mt-2 break-all">
                    {fileName} · {pages} pages
                  </p>
                )}
              </label>
              <div className="grid grid-cols-2 gap-3 mt-4">
                <label>
                  Paper size
                  <select
                    className="field mt-1"
                    value={paper}
                    onChange={(e) => setPaper(e.target.value)}
                  >
                    <option>A4</option>
                    <option>A3</option>
                  </select>
                </label>
                <label>
                  Colour
                  <select
                    className="field mt-1"
                    value={colour}
                    onChange={(e) => setColour(e.target.value)}
                  >
                    <option value="bw">Black & white</option>
                    <option value="colour">Colour</option>
                  </select>
                </label>
                <label>
                  Sides
                  <select
                    className="field mt-1"
                    value={duplex ? 'double' : 'single'}
                    onChange={(e) => setDuplex(e.target.value === 'double')}
                  >
                    <option value="single">Single-side</option>
                    <option value="double">Double-side</option>
                  </select>
                </label>
                <label>
                  Copies
                  <input
                    className="field mt-1"
                    type="number"
                    min={1}
                    max={100}
                    value={copies}
                    onChange={(e) => setCopies(e.target.valueAsNumber || 0)}
                  />
                </label>
              </div>
              {counts && (
                <div className="bg-canvas rounded-control p-3 mt-4 flex justify-between">
                  <div>
                    <p className="muted">Printed pages</p>
                    <strong>{counts.printedPages}</strong>
                  </div>
                  <div>
                    <p className="muted">Paper sheets</p>
                    <strong>{counts.sheets}</strong>
                  </div>
                </div>
              )}
              <p className="mt-4 flex gap-2 text-sm text-muted">
                <ShieldCheck className="size-5 shrink-0 text-primary" />
                The document stays on your device. Pricing, payment and order submission will be
                available after storage integration.
              </p>
              <button className="button w-full mt-3" disabled>
                Submit print order (not available)
              </button>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
