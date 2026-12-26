import { createElement, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

// A dialog whose code is loaded separately, so the first screen doesn't wait
// for it. The browser loads it once idle (data/pagePrefetch.js), so it normally
// opens at once; if it isn't there yet, it opens as soon as it arrives. Mount
// it only while open. If the code can't be loaded, it says so and closes, and
// the next try loads it again (React.lazy would crash the page instead).
export function lazyDialog(factory) {
  let Loaded = null;
  let pending = null;
  const preload = () => {
    pending ??= factory().then(
      (module) => { Loaded = module.default; },
      (error) => { pending = null; throw error; },
    );
    return pending;
  };

  function Dialog(props) {
    const [ready, setReady] = useState(Loaded !== null);
    const onClose = useRef(props.onClose);
    useEffect(() => { onClose.current = props.onClose; });
    useEffect(() => {
      if (ready) return undefined;
      let mounted = true;
      preload().then(
        () => { if (mounted) setReady(true); },
        () => {
          if (!mounted) return;
          toast.error("Couldn't open this. Check your connection and try again, or reload to get the latest version.", {
            action: { label: 'Reload', onClick: () => window.location.reload() },
          });
          onClose.current?.();
        },
      );
      return () => { mounted = false; };
    }, [ready]);
    return ready ? createElement(Loaded, props) : null;
  }
  Dialog.preload = preload;
  return Dialog;
}
