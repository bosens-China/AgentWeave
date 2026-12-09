import {
  CheckOutlined,
  DesktopOutlined,
  MoonOutlined,
  SunOutlined,
} from '@ant-design/icons'
import type { ThemeMode } from '../../hooks/use-theme'

function ThemeMockupPane({ variant }: { variant: 'light' | 'dark' }) {
  const isDark = variant === 'dark'
  const sidebarBg = isDark ? '#16171a' : '#f3f4f6'
  const canvasBg = isDark ? '#111214' : '#fafafa'
  const surfaceBg = isDark ? '#1b1c20' : '#ffffff'
  const borderColor = isDark ? '#2c2e36' : '#e5e7eb'
  const barStrong = isDark ? '#e4e4e7' : '#27272a'
  const barMuted = isDark ? '#3a3d48' : '#d4d4d8'
  const barSubtle = isDark ? '#262830' : '#ececef'

  return (
    <div
      className="flex h-full w-full"
      style={{ backgroundColor: canvasBg }}
      aria-hidden="true"
    >
      <div
        className="w-[30%] h-full p-2.5 flex flex-col gap-2 border-r border-r-solid"
        style={{ backgroundColor: sidebarBg, borderColor }}
      >
        <div
          className="h-2 w-9 rounded-full"
          style={{ backgroundColor: barStrong }}
        />
        <div
          className="h-2 w-full rounded"
          style={{ backgroundColor: barSubtle }}
        />
        <div
          className="h-2 w-4/5 rounded"
          style={{ backgroundColor: barMuted }}
        />
        <div
          className="h-2 w-3/4 rounded mt-auto"
          style={{ backgroundColor: barSubtle }}
        />
      </div>
      <div className="flex-1 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div
            className="h-2 w-12 rounded-full"
            style={{ backgroundColor: barMuted }}
          />
          <div
            className="h-2 w-6 rounded-full"
            style={{ backgroundColor: barStrong }}
          />
        </div>
        <div
          className="flex-1 rounded-md border border-solid p-2 flex flex-col gap-2"
          style={{ backgroundColor: surfaceBg, borderColor }}
        >
          <div
            className="h-2 w-3/5 rounded-full"
            style={{ backgroundColor: barStrong }}
          />
          <div
            className="h-1.5 w-4/5 rounded-full"
            style={{ backgroundColor: barMuted }}
          />
          <div
            className="h-1.5 w-2/5 rounded-full"
            style={{ backgroundColor: barSubtle }}
          />
        </div>
      </div>
    </div>
  )
}

export function ThemePreviewCard({
  option,
  selected,
  onSelect,
}: {
  option: { value: ThemeMode; label: string; hint: string }
  selected: boolean
  onSelect: () => void
}) {
  const icon =
    option.value === 'light' ? (
      <SunOutlined />
    ) : option.value === 'dark' ? (
      <MoonOutlined />
    ) : (
      <DesktopOutlined />
    )

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`group text-left rounded-xl p-3 border border-solid transition-all cursor-pointer flex flex-col gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aw-text)]/30 ${
        selected
          ? 'border-[var(--aw-text)] bg-[var(--aw-subtle)]/65 shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
          : 'border-[var(--aw-border)] bg-transparent hover:border-[var(--aw-text-muted)]/60 hover:bg-[var(--aw-surface-hover)]'
      }`}
    >
      <div className="aspect-[16/10] min-h-[92px] max-h-[144px] w-full rounded-lg overflow-hidden border border-solid border-[var(--aw-border)]">
        {option.value === 'system' ? (
          <div className="relative h-full w-full flex">
            <div className="w-1/2 h-full overflow-hidden border-r border-r-solid border-r-[#9ca3af]/40">
              <div className="w-[200%] h-full">
                <ThemeMockupPane variant="light" />
              </div>
            </div>
            <div className="w-1/2 h-full overflow-hidden">
              <div className="w-[200%] h-full -translate-x-1/2">
                <ThemeMockupPane variant="dark" />
              </div>
            </div>
          </div>
        ) : (
          <ThemeMockupPane variant={option.value} />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--aw-text)]">
            <span className="text-xs text-[var(--aw-text-secondary)]">
              {icon}
            </span>
            <span>{option.label}</span>
          </div>
          <div className="text-[11px] text-[var(--aw-text-muted)] mt-0.5 truncate">
            {option.hint}
          </div>
        </div>

        <span
          className={`grid place-items-center size-4.5 rounded-full border border-solid shrink-0 transition-colors ${
            selected
              ? 'bg-[var(--aw-text)] border-[var(--aw-text)] text-[var(--aw-surface)]'
              : 'border-[var(--aw-border)] bg-transparent group-hover:border-[var(--aw-text-muted)]'
          }`}
        >
          {selected && <CheckOutlined className="text-[10px]" />}
        </span>
      </div>
    </button>
  )
}
