import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, MessageSquareWarning, Send } from 'lucide-react';
import { apiFetch } from '../hooks/useApi';
import { inputCls } from '../utils/formHelpers';
import { previousPage, recentErrors } from '../utils/errorReporter';
import { CURRENT_VERSION } from '../data/changelog';
import { pageList } from '../components/Layout/pageList';

const MAX = 2000;

// The page the person was on before this one, by its name.
function fromPage(path) {
  if (!path || !path.startsWith('/')) return null;
  const page = pageList({ hasCashoutAccess: true, scheduleC: true }).find((p) => p.to === path);
  return { path, label: page?.label || path };
}

// "Report an issue": a short message that goes to the app's owner on Discord
// with the page, app version, device and the last few errors this browser saw.
const ReportIssue = () => {
  const navigate = useNavigate();
  const from = useMemo(() => fromPage(previousPage()), []);
  const errors = useMemo(() => recentErrors(), []);
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState('idle'); // idle | sending | sent
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (status === 'sending') return;
    if (!description.trim()) { setError('Say what went wrong.'); return; }
    setStatus('sending');
    setError('');
    try {
      const response = await apiFetch('/api/error-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description: description.trim(),
          page: from?.path || null,
          app_version: CURRENT_VERSION,
          recent_errors: errors,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body?.details?.[0]?.message || body?.error || "Couldn't send the report. Try again.");
      }
      setStatus('sent');
      setDescription('');
    } catch (err) {
      setStatus('idle');
      setError(err?.message && !/fetch/i.test(err.message) ? err.message : "Couldn't reach the server. Check your connection and try again.");
    }
  };

  const facts = [
    from && `the page you were on (${from.label})`,
    `the app version (v${CURRENT_VERSION})`,
    'your browser and device',
    errors.length > 0 && `the last ${errors.length === 1 ? 'error' : `${errors.length} errors`} the app hit here`,
  ].filter(Boolean);

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto w-full max-w-2xl space-y-5 px-4 py-6 pb-10 sm:px-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-white">Report an issue</h1>
          <p className="mt-1 text-sm text-gray-400">Something broken, wrong or confusing? Tell us and it goes straight to the developer.</p>
        </div>

        {status === 'sent' ? (
          <div className="card p-5 space-y-4" role="status">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--dp-green-text,#34d399)]" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Thanks, your report was sent.</p>
                <p className="mt-1 text-sm text-gray-400">It's been passed on with the details listed on this page.</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {from && <button type="button" className="page-btn page-btn-primary" onClick={() => navigate(from.path)}>Back to {from.label}</button>}
              <button type="button" className="page-btn" onClick={() => setStatus('idle')}>Report something else</button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="card p-5 space-y-4" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="issue-description" className="flex items-center justify-between gap-2 text-xs font-medium text-gray-400">
                <span>What happened?</span>
                <span className="tabular-nums text-gray-500">{description.length}/{MAX}</span>
              </label>
              <textarea
                id="issue-description"
                value={description}
                onChange={(e) => { setDescription(e.target.value); if (error) setError(''); }}
                rows={6}
                maxLength={MAX}
                placeholder="e.g. I tapped Save on Record Sale and nothing happened. I expected the sale to show on Statuses."
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={error ? 'issue-error' : undefined}
                className={`${inputCls()} resize-y min-h-[140px]`}
              />
              {error && <p id="issue-error" role="alert" className="text-xs text-[var(--dp-red-text,#f87171)]">{error}</p>}
            </div>

            <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3 text-xs text-gray-400">
              <p className="flex items-center gap-1.5 font-medium text-gray-300">
                <MessageSquareWarning className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" /> Sent with your message
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                {facts.map((fact) => <li key={fact}>{fact}</li>)}
              </ul>
              {errors.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-white/10 pt-2" aria-label="Recent errors">
                  {errors.map((e, i) => (
                    <li key={i} className="line-clamp-2 break-words font-mono text-[11px] text-gray-500">{e.at} {e.message}</li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              {from && <button type="button" className="page-btn" onClick={() => navigate(from.path)}>Cancel</button>}
              <button type="submit" className="page-btn page-btn-primary" disabled={status === 'sending'}>
                <Send className="h-4 w-4" aria-hidden="true" /> {status === 'sending' ? 'Sending…' : 'Send report'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default ReportIssue;
