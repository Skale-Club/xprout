import { Component, useEffect, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { mockFetch } from './fixture-data';
import { isolateBrowserEffects } from './next-adapters';
import '@/app/globals.css';

declare global {
  interface Window {
    __UI_EXPLORER_READY__?: boolean;
    __UI_EXPLORER_ERROR__?: string;
  }
}

function recordFailure(error: unknown) {
  window.__UI_EXPLORER_READY__ = false;
  window.__UI_EXPLORER_ERROR__ = error instanceof Error ? error.message : String(error);
}

function Failure({ error }: { error: Error }) {
  recordFailure(error);
  return (
    <section className="preview-error" role="alert">
      <h1>Fixture failed</h1>
      <p>{error.message}</p>
    </section>
  );
}

class PreviewBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    return error ? <Failure error={error} /> : this.props.children;
  }
}

function Ready({ feed }: { feed: boolean }) {
  useEffect(() => {
    let mounted = true;
    let frame: number;
    const deadline = performance.now() + 18_000;
    const markReady = () => {
      // Mobile MenuPage loads its real feed client lazily. Wait for the
      // feed scroller so a cache entry never captures the loading state.
      const waitForFeed =
        feed &&
        innerWidth < 768 &&
        !document.querySelector('[aria-label="Swipe vertically through dishes"]');
      if (!mounted || window.__UI_EXPLORER_ERROR__) return;
      if (waitForFeed || document.querySelector('[data-ui-explorer-suspense]')) {
        if (performance.now() > deadline) {
          recordFailure(new Error('The fixture did not finish rendering.'));
          return;
        }
        frame = requestAnimationFrame(markReady);
        return;
      }
      window.__UI_EXPLORER_READY__ = true;
    };
    void document.fonts.ready.then(() => {
      if (mounted)
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(markReady);
        });
    });
    return () => {
      mounted = false;
      cancelAnimationFrame(frame);
    };
  }, [feed]);
  return null;
}

async function mount() {
  const root = createRoot(document.getElementById('app')!);
  window.__UI_EXPLORER_READY__ = false;
  window.addEventListener('error', (event) => recordFailure(event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => recordFailure(event.reason));
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario');
  const name = params.get('name');

  try {
    window.fetch = mockFetch(scenario);
    isolateBrowserEffects();
    const { componentFixtures, screenFixtures } = await import('./fixtures');
    const fixtureName = scenario ?? name ?? '';
    const registry = scenario ? screenFixtures : componentFixtures;
    if (!Object.hasOwn(registry, fixtureName))
      throw new Error(`Unknown fixture: ${fixtureName || '(missing name)'}`);
    const Fixture: ComponentType = registry[fixtureName];
    root.render(
      <PreviewBoundary>
        <header className="preview-header">
          {scenario ? 'Screen preview · fictional data' : 'Component fixture · fictional data'}
        </header>
        <Fixture />
        <Ready feed={scenario === 'menu-feed'} />
      </PreviewBoundary>,
    );
  } catch (error) {
    root.render(<Failure error={error instanceof Error ? error : new Error(String(error))} />);
  }
}

void mount();
