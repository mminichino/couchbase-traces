/** The slice of rrweb's event model the replay code reads. */
export type RrwebEvent = {
  type: number;
  timestamp: number;
  data?: unknown;
};

/** The slice of rrweb's node mirror the replay code reads. */
export type Mirror = {
  getNode(id: number): Node | null;
  getId(node: Node): number;
  getMeta(node: Node): unknown;
};

// Event and source numbers from rrweb's public types.
export const EVENT_FULL_SNAPSHOT = 2;
export const EVENT_INCREMENTAL = 3;
const SOURCE_MUTATION = 0;
const SOURCE_MOUSE_MOVE = 1;
const SOURCE_MOUSE_INTERACTION = 2;
const SOURCE_SCROLL = 3;
const SOURCE_INPUT = 5;
const SOURCE_TOUCH_MOVE = 6;
const SOURCE_DRAG = 12;
const INTERACTION_FOCUS = 5;
const INTERACTION_BLUR = 6;

type Fields = Record<string, any>;

const fieldsOf = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

/** Movement, scrolling, touch, drag, a real click, or typing the user did. */
export function isUserInput(event: RrwebEvent): boolean {
  if (event.type !== EVENT_INCREMENTAL) return false;
  const data = fieldsOf(event.data);
  switch (data.source) {
    case SOURCE_MOUSE_MOVE:
    case SOURCE_SCROLL:
    case SOURCE_TOUCH_MOVE:
    case SOURCE_DRAG:
      return true;
    case SOURCE_MOUSE_INTERACTION:
      return data.type !== INTERACTION_FOCUS && data.type !== INTERACTION_BLUR;
    case SOURCE_INPUT:
      return data.userTriggered === true;
    default:
      return false;
  }
}

export function attributeMutations(
  event: RrwebEvent,
): { id: number }[] | undefined {
  if (event.type !== EVENT_INCREMENTAL) return undefined;
  const data = fieldsOf(event.data);
  return data.source === SOURCE_MUTATION && Array.isArray(data.attributes)
    ? data.attributes
    : undefined;
}

/** The node an incremental event is about, when it names one. */
function subjectId(data: Fields): number | undefined {
  return (
    data.id ??
    data.positions?.[0]?.id ??
    (data.adds?.[0] ?? data.removes?.[0])?.parentId ??
    (data.texts?.[0] ?? data.attributes?.[0])?.id
  );
}

const isDocument = (node: Node): node is Document =>
  node.nodeType === Node.DOCUMENT_NODE;

function parentFrameElement(node: Node): Element | null {
  const doc = isDocument(node) ? node : node.ownerDocument;
  return doc?.defaultView?.frameElement ?? null;
}

/** rrweb marks a blocked element with `rr_width` among its attributes. */
function isBlockedPlaceholder(meta: unknown): boolean {
  if (typeof meta !== 'object' || meta === null) return false;
  const attributes: unknown = Reflect.get(meta, 'attributes');
  return (
    typeof attributes === 'object' &&
    attributes !== null &&
    Reflect.get(attributes, 'rr_width') !== undefined
  );
}

/**
 * rrweb records a blocked iframe as an empty placeholder carrying its size in
 * `rr_width`. Events from inside such a frame are noise and are dropped.
 */
export function isFromBlockedFrame(event: RrwebEvent, mirror: Mirror): boolean {
  if (event.type !== EVENT_INCREMENTAL) return false;
  const id = subjectId(fieldsOf(event.data));
  let node: Node | null = id === undefined ? null : mirror.getNode(id);
  while (node) {
    if (isBlockedPlaceholder(mirror.getMeta(node))) return true;
    node = parentFrameElement(node);
  }
  return false;
}
