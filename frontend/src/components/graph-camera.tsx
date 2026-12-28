import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  Keyboard,
  LocateFixed,
  Map as MapIcon,
  Maximize,
  Minimize,
  Minus,
  Plus,
  Scan,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  createGraphCamera,
  type CameraAction,
  type CameraLayout,
  type WheelMode,
} from '../lib/graph-camera.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import './graph-camera.css';

export interface CameraPreferences {
  wheel: WheelMode;
  setWheel: (value: WheelMode) => void;
}
interface CameraProps extends CameraLayout, CameraPreferences {
  full: boolean;
  setFull: (value: boolean) => void;
}

const shortcuts = [
  ['Pan', 'Arrow keys'],
  ['Pan faster', 'Shift + arrows'],
  ['Zoom in or out', '+ / −'],
  ['Fit graph', '0'],
  ['Reset to 100%', '1'],
  ['Focus selected task', 'F'],
  ['Toggle overview map', 'M'],
  ['Back to parent', 'Alt + ←'],
  ['Search tasks', '/'],
  ['Show controls', '?'],
  ['Exit full screen', 'Esc'],
];

function GraphGuide({
  open,
  close,
  wheel,
  setWheel,
  mobile,
}: {
  open: boolean;
  close: () => void;
  wheel: WheelMode;
  setWheel: (value: WheelMode) => void;
  mobile: boolean;
}) {
  const dialog = useNativeDialog(open, close);
  return createPortal(
    <dialog
      className="graph-guide"
      aria-labelledby="graph-guide-title"
      {...dialog}
    >
      <header className="dialog-head">
        <h2 id="graph-guide-title">Graph controls</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close graph controls"
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="graph-guide-body">
        <strong>Mouse wheel</strong>
        <div className="view-tabs" role="group" aria-label="Mouse wheel">
          {(['auto', 'zoom', 'pan'] as const).map((v) => (
            <button
              type="button"
              className="view-tab"
              key={v}
              onClick={() => setWheel(v)}
              aria-pressed={wheel === v}
            >
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
        <p>
          {wheel === 'auto'
            ? 'Auto uses the wheel to zoom and two-finger scrolling to pan. Choose Zoom or Pan if your device behaves differently.'
            : wheel === 'pan'
              ? 'Scroll to pan. Hold Ctrl or ⌘ while scrolling to zoom.'
              : 'Scroll vertically to zoom. Hold Shift while scrolling to move sideways.'}
        </p>
        <p>
          Drag on a task or the background to pan. Pinch to zoom. Double-click
          empty space to zoom in, or hold Shift and double-click to zoom out.
        </p>
        <dl>
          {shortcuts.map(([label, keys]) =>
            mobile && keys === 'M' ? null : (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <kbd>{keys}</kbd>
                </dd>
              </div>
            ),
          )}
        </dl>
        {!mobile && (
          <p>
            Click or drag on the overview map to move around. The highlighted
            box shows the visible area.
          </p>
        )}
      </div>
    </dialog>,
    document.body,
  );
}

export function useCamera(
  frame: RefObject<HTMLElement | null>,
  options: CameraProps,
) {
  const { wheel, setWheel } = options;
  const [mapOpen, setMapOpen] = useState(false);
  const [guide, setGuide] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const camera = useRef<ReturnType<typeof createGraphCamera> | null>(null);
  useLayoutEffect(() => {
    if (camera.current?.el !== frame.current) {
      camera.current?.destroy();
      camera.current =
        frame.current && toolbar.current
          ? createGraphCamera(frame.current, toolbar.current)
          : null;
    }
    camera.current?.layout({
      ...options,
      help: () => setGuide(true),
      toggleMap: () => setMapOpen((v) => !v),
    });
  });
  useLayoutEffect(
    () => () => {
      camera.current?.destroy();
      camera.current = null;
    },
    [],
  );
  const command = (name: CameraAction) => () => camera.current?.action(name);
  const tool = (
    name: CameraAction,
    label: string,
    key: string,
    Glyph: LucideIcon,
  ) => (
    <button
      type="button"
      className="icon-btn"
      data-zoom={name === 'in' || name === 'out' ? name : undefined}
      aria-label={label}
      title={label + ' (' + key + ')'}
      aria-pressed={name === 'map' ? mapOpen : undefined}
      onClick={command(name)}
    >
      <Glyph size={16} strokeWidth={1.8} aria-hidden="true" />
    </button>
  );
  const fullLabel = options.full ? 'Exit full screen' : 'Full screen';
  const Screen = options.full ? Minimize : Maximize;
  const controls = (
    <>
      <div
        ref={toolbar}
        className="graph-tools"
        role="group"
        aria-label="Graph controls"
      >
        {tool('out', 'Zoom out', '−', Minus)}
        <button
          type="button"
          className="percentage"
          onClick={command('reset')}
          title="Reset zoom (1)"
          aria-label="Reset zoom"
        >
          100%
        </button>
        {tool('in', 'Zoom in', '+', Plus)}
        <i />
        {tool('fit', 'Fit graph', '0', Scan)}
        {tool('focus', 'Focus selected task', 'F', LocateFixed)}
        {!options.mobile && tool('map', 'Overview map', 'M', MapIcon)}
        <i />
        {tool('help', 'Graph shortcuts', '?', Keyboard)}
      </div>
      <button
        type="button"
        className="icon-btn screen"
        aria-label={fullLabel}
        title={fullLabel}
        onClick={() => options.setFull(!options.full)}
      >
        <Screen size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <GraphGuide
        open={guide}
        close={() => setGuide(false)}
        wheel={wheel}
        setWheel={setWheel}
        mobile={options.mobile}
      />
    </>
  );
  return { controls, mapOpen };
}
