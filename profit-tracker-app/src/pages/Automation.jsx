import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Check, CheckCheck, Mail, RotateCcw, Settings2, Zap } from 'lucide-react';
import { useActivity, useAutomationReview, useAutomationReviewMutations, useEmailAccounts, useEmailAutomation } from '../hooks/useApi';
import { describeAutomation } from '../utils/automationText';
import { AUTOMATIONS } from '../data/emailAutomations';
import LoadError from '../components/UI/LoadError';
import ChangeDetailsModal from '../components/Automation/ChangeDetailsModal';
import AutomationListView from '../components/Automation/AutomationListView';
import { canUndo, isOpen, undoLabel, undoText } from '../utils/automationShared';

// What ProfitTracker changed on its own from the user's email, newest first,
// in plain words. The changes already happened; the check mark says one looks
// right and moves it to Done, and Undo takes it back (api
// services/email/review.js: undo, plus unlinking the order so it isn't done
// again). Details shows each field it wrote. The same entries are in Activity.

function ago(iso) {
  if (!iso) return null;
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function Segmented({ label, options, value, onPick, counts = {} }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-lg border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] p-1">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onPick(id)}
          className={`flex min-h-[36px] items-center gap-1.5 rounded-md px-3.5 text-[13px] font-semibold transition-colors ${value === id ? 'bg-white/[0.1] text-[var(--dp-text-primary)] shadow-sm' : 'text-gray-500 hover:text-[var(--dp-text-primary)]'}`}
        >
          {text}
          {counts[id] > 0 && <span className="min-w-[20px] rounded-full bg-[var(--dp-accent-solid)] px-1.5 text-center text-[11px] leading-5 text-white tabular-nums">{counts[id] > 99 ? '99+' : counts[id]}</span>}
        </button>
      ))}
    </div>
  );
}

// One line under the title: is email being read, and how many automations are on.
function StatusLine() {
  const { data: settings } = useEmailAutomation();
  const { data: accounts = [] } = useEmailAccounts();
  const connected = Array.isArray(accounts) ? accounts.filter((a) => a.status !== 'disconnected') : [];
  const lastSync = connected.map((a) => a.last_synced_at).filter(Boolean).sort().pop();
  const on = settings ? AUTOMATIONS.filter(([key]) => settings[key]).length : null;
  const parts = [
    connected.length === 0 ? 'No email connected' : lastSync ? `Checked ${ago(lastSync)}` : 'Not checked yet',
    connected.length > 1 ? `${connected.length} inboxes` : null,
    on != null ? `${on} of ${AUTOMATIONS.length} automations on` : null,
  ].filter(Boolean);
  return (
    <div className="mt-1 flex items-start justify-between gap-3">
      <p className="min-w-0 text-sm text-gray-400">
        <Mail size={14} aria-hidden="true" className="mr-1.5 inline-block align-[-2px]" />
        {parts.join(' · ')}
      </p>
      <Link to="/settings" state={{ tab: 'email' }} aria-label="Email automation settings" className="-mt-1.5 inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-md px-2 text-sm font-medium text-[var(--dp-accent-text)] hover:bg-white/[0.05]">
        <Settings2 size={15} aria-hidden="true" /><span aria-hidden="true">Settings</span>
      </Link>
    </div>
  );
}

export default function Automation() {
  const [view, setView] = useState('open');
  const { data, isLoading, isError, refetch, isRefetching, hasNextPage, fetchNextPage, isFetchingNextPage } = useActivity(undefined, 'email', view);
  const { data: review } = useAutomationReview();
  const { confirm, reject, name: nameMutation } = useAutomationReviewMutations();
  const [pendingId, setPendingId] = useState(null);
  const [details, setDetails] = useState(null);
  const toConfirm = review?.to_confirm ?? 0;

  const rows = useMemo(() => (data?.pages.flatMap((page) => page.entries) ?? []).map((entry) => {
    const change = describeAutomation(entry);
    // A purchase made from the email shows its name now (it may have been named since).
    return { entry, change: entry.purchase?.name ? { ...change, subject: entry.purchase.name } : change };
  }), [data]);
  const openRows = rows.filter((r) => isOpen(r.entry)).map((r) => r.entry);

  const handleConfirm = async (entries) => {
    const list = Array.isArray(entries) ? entries : [entries];
    setPendingId(list.length === 1 ? list[0].id : 'all');
    try {
      const { confirmed } = await confirm.mutateAsync(list.map((e) => e.id));
      if (list.length > 1) toast.success(`${confirmed} marked as looking right. They're in Done.`);
      setDetails(null);
    } catch (err) {
      toast.error(`Could not save: ${err.message}`);
    } finally {
      setPendingId(null);
    }
  };

  const handleName = async (entry, name) => {
    setPendingId(entry.id);
    try {
      await nameMutation.mutateAsync({ id: entry.id, name });
      toast.success(`Named it “${name}”.`);
      setDetails(null);
    } catch (err) {
      toast.error(`Could not rename: ${err.message}`);
    } finally {
      setPendingId(null);
    }
  };

  const handleUndo = async (entry, kind) => {
    if (!window.confirm(undoText(kind))) return;
    setPendingId(entry.id);
    try {
      await reject.mutateAsync(entry.id);
      toast.success(kind === 'sorted' ? 'Brought back as business.' : 'Undone.');
      setDetails(null);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setPendingId(null);
    }
  };

  if (isError && !data) return <LoadError title="Email automation" what="the automatic changes" onRetry={refetch} retrying={isRefetching} />;

  const busy = pendingId !== null;
  const openDetails = (entry, change) => setDetails({ entry, change });
  const detailOpen = details && isOpen(details.entry);
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 pb-10 sm:px-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--dp-text-primary)]">Email automation</h1>
          <StatusLine />
          <p className="mt-2 max-w-xl text-sm text-gray-400">
            Changes ProfitTracker made from your email. Check that they look right, or undo them.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented label="Show" options={[['open', 'To check'], ['done', 'Done']]} value={view} onPick={setView} counts={{ open: toConfirm }} />
          {view === 'open' && openRows.length > 1 && (
            <button type="button" disabled={busy} onClick={() => handleConfirm(openRows)} className="page-btn page-btn-secondary">
              <CheckCheck size={15} aria-hidden="true" style={{ color: 'var(--dp-green-text)' }} /> All {openRows.length} look right
            </button>
          )}
        </div>

        {isLoading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : rows.length === 0 ? (
          <div className="rounded-xl border border-[color:var(--dp-border)] bg-[var(--dp-card-bg)] px-6 py-14 text-center">
            <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl" style={{ background: view === 'open' ? 'var(--dp-green-bg)' : 'var(--dp-neutral-bg)' }}>
              {view === 'open'
                ? <CheckCheck className="h-7 w-7" style={{ color: 'var(--dp-green-text)' }} aria-hidden="true" />
                : <Zap className="h-7 w-7" style={{ color: 'var(--dp-neutral-text)' }} aria-hidden="true" />}
            </span>
            <p className="text-lg font-semibold text-[var(--dp-text-primary)]">{view === 'open' ? 'Nothing to check' : 'Nothing done yet'}</p>
            <p className="mx-auto mt-1 max-w-sm text-sm text-gray-400">
              {view === 'open'
                ? 'When your email links an order, adds tracking or a receipt comes in, the change shows up here.'
                : "Changes you've checked or undone move here. You can still undo one for 30 days."}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            <AutomationListView rows={rows} busy={busy} onConfirm={handleConfirm} onUndo={handleUndo} onDetails={openDetails} onName={handleName} />
          </div>
        )}
        {hasNextPage && (
          <button type="button" onClick={() => fetchNextPage()} disabled={isFetchingNextPage} className="page-btn page-btn-secondary">
            {isFetchingNextPage ? 'Loading…' : 'Show older'}
          </button>
        )}
      </div>

      {details && (
        <ChangeDetailsModal
          entry={details.entry}
          change={details.change}
          onClose={() => setDetails(null)}
          onName={(name) => handleName(details.entry, name)}
          busy={busy}
          actions={detailOpen || canUndo(details.entry) ? (
            <>
              {canUndo(details.entry) && (
                <button type="button" disabled={busy} onClick={() => handleUndo(details.entry, details.change.kind)} className="page-btn page-btn-secondary">
                  <RotateCcw size={14} aria-hidden="true" /> {undoLabel(details.change.kind)}
                </button>
              )}
              {detailOpen && (
                <button type="button" disabled={busy} onClick={() => handleConfirm(details.entry)} className="page-btn page-btn-primary">
                  <Check size={14} aria-hidden="true" /> Looks right
                </button>
              )}
            </>
          ) : null}
        />
      )}
    </div>
  );
}
