// Projected offline by tools/atlas-needle/project.mjs. Decorative only.
export function AtlasNeedle({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} width="28" height="28" viewBox="-15 -15 30 30" fill="currentColor">
      <circle r="11" fill="none" stroke="currentColor" opacity=".38" />
      <path d="M0 -14L-5 0L-0.5 0L0 -1.4Z" fill="var(--needle-highlight, currentColor)" opacity="1" />
      <path d="M-5 0L0 14L0 1.4L-0.5 0Z" opacity="0.52" />
      <path d="M0 14L5 0L0.5 0L0 1.4Z" opacity="0.32" />
      <path d="M5 0L0 -14L0 -1.4L0.5 0Z" opacity="0.7" />
      <path d="M0 -1.4L-0.5 0L0 1.4L0.5 0Z" opacity="1" />
    </svg>
  );
}
