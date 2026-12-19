import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { BillingSimulator } from './components/BillingSimulator';
import { Checkout } from './components/Checkout';
import { Dashboard } from './components/Dashboard';
import { Guide } from './components/Guide';
import { InvoiceHistory } from './components/InvoiceHistory';
import { PlanSelection } from './components/PlanSelection';
import type { BillingEvent, BillingInterval, InvoiceWithDetails, Me, Plan, Subscription } from './types';

type View = 'plans' | 'checkout' | 'dashboard' | 'invoices' | 'guide';

export interface AppState {
  plans: Plan[];
  me: Me | null;
  subscription: Subscription | null;
  invoices: InvoiceWithDetails[];
}

export function App() {
  const [state, setState] = useState<AppState>({ plans: [], me: null, subscription: null, invoices: [] });
  const [view, setView] = useState<View>('plans');
  const [selection, setSelection] = useState<{ plan: Plan; interval: BillingInterval } | null>(null);
  const [log, setLog] = useState<BillingEvent[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [plans, me, subscription, invoices] = await Promise.all([
        api.plans(),
        api.me(),
        api.subscription(),
        api.invoices(),
      ]);
      setState({ plans, me, subscription, invoices });
      setLoadError(null);
      return subscription;
    } catch (e) {
      setLoadError((e as Error).message);
      return null;
    }
  }, []);

  useEffect(() => {
    refresh().then((sub) => {
      if (sub && sub.status !== 'canceled') setView('dashboard');
    });
  }, [refresh]);

  const pushEvents = (events: BillingEvent[]) =>
    setLog((l) => {
      // Repeated "nothing was due" entries would bury the real events, so keep only the latest.
      const previous = events[0]?.type === 'noop' && l[0]?.type === 'noop' ? l.slice(1) : l;
      return [...events.slice().reverse(), ...previous].slice(0, 50);
    });
  const live = state.subscription && state.subscription.status !== 'canceled' ? state.subscription : null;

  return (
    <div className="layout">
      <header className="topbar">
        <div className="brand">Billing Demo</div>
        <nav>
          <button className={view === 'plans' || view === 'checkout' ? 'active' : ''} onClick={() => setView('plans')}>
            Plans
          </button>
          <button className={view === 'dashboard' ? 'active' : ''} onClick={() => setView('dashboard')}>
            Subscription
          </button>
          <button className={view === 'invoices' ? 'active' : ''} onClick={() => setView('invoices')}>
            Invoices <span className="count">{state.invoices.length}</span>
          </button>
          <button className={view === 'guide' ? 'active' : ''} onClick={() => setView('guide')}>
            How it works
          </button>
        </nav>
        <div className="user">{state.me?.user.email}</div>
      </header>

      {loadError && <div className="banner error">Cannot reach the API: {loadError}. Is the server running?</div>}

      <div className="content">
        <main>
          {view === 'plans' && (
            <PlanSelection
              plans={state.plans}
              subscription={live}
              onChoose={(plan, interval) => {
                setSelection({ plan, interval });
                setView('checkout');
              }}
              onChanged={async () => {
                await refresh();
                setView('dashboard');
              }}
            />
          )}
          {view === 'checkout' && selection && (
            <Checkout
              plan={selection.plan}
              interval={selection.interval}
              testCards={state.me?.testCards ?? {}}
              onBack={() => setView('plans')}
              onSuccess={async () => {
                await refresh();
                setView('dashboard');
              }}
              onFailure={refresh}
            />
          )}
          {view === 'dashboard' && (
            <Dashboard
              subscription={state.subscription}
              me={state.me}
              invoices={state.invoices}
              onRefresh={refresh}
              onChangePlan={() => setView('plans')}
              onViewInvoices={() => setView('invoices')}
              onEvents={pushEvents}
            />
          )}
          {view === 'invoices' && <InvoiceHistory invoices={state.invoices} />}
          {view === 'guide' && <Guide onStart={() => setView('plans')} />}
        </main>
        <aside>
          <BillingSimulator
            now={state.me?.now ?? null}
            subscription={live}
            creditCents={state.me?.user.creditBalanceCents ?? 0}
            log={log}
            onEvents={pushEvents}
            onRefresh={refresh}
            onReset={async () => {
              setLog([]);
              await refresh();
              setView('plans');
            }}
          />
        </aside>
      </div>
    </div>
  );
}
