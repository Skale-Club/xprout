import { lazy, Suspense, useMemo, type ComponentProps, type ComponentType } from 'react';

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & {
  href: string | { pathname?: string };
  prefetch?: boolean | null;
  replace?: boolean;
  scroll?: boolean;
  onNavigate?: unknown;
};

export function Link({
  href,
  prefetch: _prefetch,
  replace: _replace,
  scroll: _scroll,
  onNavigate: _onNavigate,
  ...props
}: LinkProps) {
  return <a {...props} href="#" data-preview-href={typeof href === 'string' ? href : href.pathname} />;
}

type ImageProps = Omit<ComponentProps<'img'>, 'src'> & {
  src: string | { src: string };
  fill?: boolean;
  priority?: boolean;
  unoptimized?: boolean;
  placeholder?: string;
  blurDataURL?: string;
  loader?: unknown;
};

export function Image({
  src,
  fill,
  priority,
  unoptimized: _unoptimized,
  placeholder: _placeholder,
  blurDataURL: _blurDataURL,
  loader: _loader,
  style,
  loading,
  alt,
  ...props
}: ImageProps) {
  const path = typeof src === 'string' ? src : src.src;
  const allowed = /^(?:\/(?![\\/])|data:image\/|blob:)/i.test(path);
  if (!allowed) return null;

  return (
    <img
      {...props}
      src={path}
      alt={alt}
      loading={priority ? 'eager' : loading}
      style={fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style}
    />
  );
}

export function usePathname() {
  return window.location.pathname;
}

export function useSearchParams() {
  const search = window.location.search;
  return useMemo(() => new URLSearchParams(search), [search]);
}

const ignoreNavigation = () => {};
const router = {
  push: ignoreNavigation,
  replace: ignoreNavigation,
  prefetch: ignoreNavigation,
  refresh: ignoreNavigation,
  back: ignoreNavigation,
  forward: ignoreNavigation,
};

export function useRouter() {
  return router;
}

export function redirect(): never {
  throw new Error('This preview attempted to navigate.');
}

export function notFound(): never {
  throw new Error('This fixture requires the application route.');
}

type Loaded<P> = ComponentType<P> | { default: ComponentType<P> };

export function Dynamic<P extends object>(
  load: () => Promise<Loaded<P>>,
  options?: { loading?: ComponentType<{ isLoading: boolean }> },
) {
  const View = lazy(async () => {
    const loadedComponent = await load();
    return 'default' in loadedComponent ? loadedComponent : { default: loadedComponent };
  });
  const Loading = options?.loading;
  return function LocalDynamic(props: P) {
    return (
      <Suspense
        fallback={
          <div data-ui-explorer-suspense aria-busy="true">
            {Loading ? <Loading isLoading /> : null}
          </div>
        }
      >
        <View {...props} />
      </Suspense>
    );
  };
}

function previewStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(String(key)) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => { data.delete(String(key)); },
    setItem: (key, value) => { data.set(String(key), String(value)); },
  };
}

export function isolateBrowserEffects() {
  // The real menu restores carts and open sheets from storage. Keep those
  // changes inside this preview so another fixture starts from its own props.
  for (const key of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, key, { value: previewStorage(), configurable: true });
  }
  window.open = () => null;
  window.print = () => {};
  navigator.sendBeacon = () => false;
  navigator.vibrate = () => false;
  if (typeof document.execCommand === 'function') {
    const exec = document.execCommand.bind(document);
    document.execCommand = (command, showUI, value) =>
      ['copy', 'cut', 'paste', 'print'].includes(command.toLowerCase())
        ? false
        : exec(command, showUI, value);
  }
  for (const key of ['clipboard', 'geolocation', 'usb', 'serial', 'xr']) {
    Object.defineProperty(navigator, key, { value: undefined, configurable: true });
  }
  Object.defineProperty(window, 'NDEFReader', { value: undefined, configurable: true });
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new Error('Media capture is disabled in UI Explorer.');
    };
  }
  document.addEventListener('submit', (event) => event.preventDefault(), true);
  for (const eventType of ['click', 'auxclick', 'contextmenu']) {
    document.addEventListener(
      eventType,
      (event) => {
        if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault();
      },
      true,
    );
  }
}
