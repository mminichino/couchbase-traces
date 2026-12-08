import { logs } from '@opentelemetry/api-logs';

const SCOPE = 'couchbase-traces.browser.resource-errors';

/** Elements whose failed load is worth a record, and the attribute with the URL. */
function resourceUrl(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined;
  switch (target.tagName) {
    case 'IMG':
    case 'SCRIPT':
    case 'AUDIO':
    case 'VIDEO':
    case 'SOURCE':
      return absolute(target.getAttribute('src'));
    case 'LINK':
      return target.getAttribute('rel')?.toLowerCase().includes('stylesheet')
        ? absolute(target.getAttribute('href'))
        : undefined;
    default:
      return undefined;
  }
}

function absolute(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value, document.baseURI).href;
  } catch {
    return value;
  }
}

/**
 * Reports failed loads of images, scripts, stylesheets and media. These
 * errors do not bubble, so they are only seen in the capture phase.
 */
export function watchResourceErrors(target: Window): () => void {
  const onError = (event: Event) => {
    const url = resourceUrl(event.target);
    if (!url) return;
    logs.getLogger(SCOPE).emit({
      eventName: 'exception',
      attributes: {
        'exception.type': 'ResourceLoadError',
        'exception.message': `Failed to load resource: ${url}`,
        'url.full': url,
      },
    });
  };
  target.addEventListener('error', onError, true);
  return () => target.removeEventListener('error', onError, true);
}
