import {
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpRight,
  ArrowRightLeft,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  Columns3,
  Eraser,
  FilePlus2,
  FileText,
  Folder,
  Github,
  Info,
  Link,
  List,
  Menu,
  Monitor,
  GitMerge,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Terminal,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from 'cn';

const icons: Record<string, LucideIcon> = {
  board: Columns3,
  move: ArrowRightLeft,
  plus: Plus,
  rename: Pencil,
  'note-add': FilePlus2,
  note: FileText,
  terminal: Terminal,
  search: Search,
  details: PanelRight,
  info: Info,
  list: List,
  folder: Folder,
  github: Github,
  settings: Settings,
  refresh: RefreshCw,
  'check-all': CheckCheck,
  eraser: Eraser,
  check: Check,
  attention: AlertTriangle,
  chevron: ChevronRight,
  close: X,
  open: ArrowUpRight,
  clock: Clock,
  merge: GitMerge,
  theme: Monitor,
  filter: SlidersHorizontal,
  sort: ArrowDownWideNarrow,
  menu: Menu,
  sidebar: PanelLeft,
  link: Link,
  undo: Undo2,
};

export function Icon({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const Component = icons[name];
  return Component ? (
    <Component
      className={cn('icon', className)}
      strokeWidth={1.7}
      size={18}
      aria-hidden="true"
    />
  ) : (
    <svg className={cn('icon', className)} aria-hidden="true">
      <use href={`#i-${name}`} />
    </svg>
  );
}

const definitions =
  '<defs>\n<symbol id="i-board" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m6-16v16"/></symbol>\n<symbol id="i-logo" viewBox="0 0 24 24"><path d="M5 5v14m7-14v10m7-10v5"/></symbol>\n<symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>\n<symbol id="i-rename" viewBox="0 0 24 24"><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/></symbol>\n<symbol id="i-note-add" viewBox="0 0 24 24"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10l6-6v-3M15 21v-6h6M19 2v6m-3-3h6"/></symbol>\n<symbol id="i-note" viewBox="0 0 24 24"><path d="M21 15V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10Zm-6 6v-6h6M7 8h10M7 12h6"/></symbol>\n<symbol id="i-terminal" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/></symbol>\n<symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></symbol>\n<symbol id="i-details" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14 4v16M6 9h5m-5 4h5"/></symbol>\n<symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.01"/></symbol>\n<symbol id="i-list" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></symbol>\n<symbol id="i-folder" viewBox="0 0 24 24"><path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11H3Z"/></symbol>\n<symbol id="i-github" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M12 .75a11.25 11.25 0 0 0-3.558 21.923c.563.104.768-.244.768-.542 0-.267-.01-.975-.015-1.913-3.13.68-3.791-1.508-3.791-1.508-.512-1.3-1.25-1.646-1.25-1.646-1.022-.7.078-.686.078-.686 1.13.08 1.725 1.16 1.725 1.16 1.005 1.723 2.637 1.225 3.28.937.102-.728.393-1.225.715-1.507-2.498-.284-5.124-1.25-5.124-5.562 0-1.229.44-2.232 1.16-3.02-.117-.284-.503-1.428.11-2.977 0 0 .945-.303 3.094 1.153A10.79 10.79 0 0 1 12 6.184c.956.004 1.918.13 2.817.378 2.148-1.456 3.09-1.153 3.09-1.153.616 1.55.23 2.693.113 2.977.722.788 1.158 1.791 1.158 3.02 0 4.322-2.63 5.275-5.136 5.553.404.35.764 1.042.764 2.1 0 1.516-.014 2.739-.014 3.11 0 .3.202.65.774.54A11.252 11.252 0 0 0 12 .75Z"/></symbol>\n<symbol id="i-settings" viewBox="0 0 24 24"><path d="M9.13 5.07 10.26 2.15 13.74 2.15 14.87 5.07 17.74 3.81 20.19 6.26 18.93 9.13 21.85 10.26 21.85 13.74 18.93 14.87 20.19 17.74 17.74 20.19 14.87 18.93 13.74 21.85 10.26 21.85 9.13 18.93 6.26 20.19 3.81 17.74 5.07 14.87 2.15 13.74 2.15 10.26 5.07 9.13 3.81 6.26 6.26 3.81 9.13 5.07Z"/><circle cx="12" cy="12" r="3"/></symbol>\n<symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5"/></symbol>\n<symbol id="i-check-all" viewBox="0 0 24 24"><path d="m2 12 4 4L16 6m-5 10 3 3L24 9"/></symbol>\n<symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></symbol>\n<symbol id="i-resolved" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="currentColor"/><path class="resolved-check" d="m7 12.5 3 3 7-7"/></symbol>\n<symbol id="i-attention" viewBox="0 0 24 24"><path d="m12 3 10 18H2Zm0 6v5m0 3h.01"/></symbol>\n<symbol id="i-chevron" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></symbol>\n<symbol id="i-pr" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M6 7v10m12 0v-5a5 5 0 0 0-5-5h-2m3-3-3 3 3 3"/></symbol>\n<symbol id="i-close" viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></symbol>\n<!-- ChatGPT/OpenAI mark, Simple Icons (CC0). -->\n<symbol id="i-chatgpt" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></symbol>\n<symbol id="i-open" viewBox="0 0 24 24"><path d="M13 4h7v7m0-7L10 14m-1-9H4v15h15v-5"/></symbol>\n<symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></symbol>\n<symbol id="i-clock-check" viewBox="0 0 24 24"><path d="M18.5 13A8 8 0 1 0 13 18.5M11 7v5l3 2m1 5 2 2 5-6"/></symbol>\n<symbol id="i-more" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></symbol>\n<symbol id="i-theme" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></symbol>\n<symbol id="i-filter" viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></symbol>\n<symbol id="i-sort" viewBox="0 0 24 24"><path d="M8 4v16m-4-4 4 4 4-4m3-12h6m-6 5h4m-4 5h2"/></symbol>\n<symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></symbol>\n<symbol id="i-link" viewBox="0 0 24 24"><path d="m9 15 6-6m-6 9-2 2a4 4 0 0 1-5-5l4-4a4 4 0 0 1 5 0m2 2a4 4 0 0 0 5 0l4-4a4 4 0 0 0-5-5l-2 2"/></symbol>\n<symbol id="i-undo" viewBox="0 0 24 24"><path d="M8 4 3 9l5 5M3 9h11a6 6 0 0 1 0 12"/></symbol>\n</defs>';

export function IconLibrary() {
  return (
    <svg
      className="icon-library"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: definitions }}
    />
  );
}
