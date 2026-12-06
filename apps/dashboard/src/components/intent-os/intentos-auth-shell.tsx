import { SparklesIcon } from '@spree/dashboard-ui/icons'
import type { ReactNode } from 'react'

/**
 * Two-column authentication layout for IntentOS login and account recovery
 * screens, preserving the responsive split layout while replacing default
 * platform branding with an IntentOS-themed visual panel.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-svh lg:grid-cols-2">
      <div className="flex flex-col gap-6 bg-background p-6 md:p-10">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm">
            <SparklesIcon className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-foreground">IntentOS</span>
        </div>

        <div className="flex flex-1 items-center justify-center">
          <div className="flex w-full max-w-sm flex-col gap-6">{children}</div>
        </div>
      </div>

      <div className="relative hidden overflow-hidden border-l border-zinc-800/80 bg-zinc-950 text-zinc-100 lg:flex lg:flex-col lg:justify-between lg:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(56,189,248,0.16),transparent_55%),radial-gradient(ellipse_at_bottom_left,rgba(16,185,129,0.12),transparent_55%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'radial-gradient(rgba(255,255,255,0.22) 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        />

        <div className="relative z-10 flex items-center justify-between">
          <span className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs font-medium text-zinc-300 backdrop-blur">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            IntentOS Operations Intelligence
          </span>
        </div>

        <div className="relative z-10 my-auto flex items-center justify-center py-8">
          <svg
            viewBox="0 0 460 340"
            className="w-full max-w-md drop-shadow-2xl"
            role="img"
            aria-label="Abstract IntentOS connected business operations network"
          >
            <defs>
              <linearGradient id="intentos-line-a" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.85" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0.65" />
              </linearGradient>
              <linearGradient id="intentos-line-b" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#818cf8" stopOpacity="0.75" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.65" />
              </linearGradient>
              <radialGradient id="intentos-core-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.35" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Ambient orbital rings */}
            <circle cx="230" cy="170" r="145" fill="url(#intentos-core-glow)" />
            <circle
              cx="230"
              cy="170"
              r="128"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1"
              strokeDasharray="4 6"
            />
            <circle
              cx="230"
              cy="170"
              r="86"
              fill="none"
              stroke="rgba(56,189,248,0.18)"
              strokeWidth="1"
            />

            {/* Connecting workflow paths */}
            <path
              d="M92 78 C 150 78, 175 130, 230 170"
              fill="none"
              stroke="url(#intentos-line-a)"
              strokeWidth="1.75"
            />
            <path
              d="M368 78 C 310 78, 285 130, 230 170"
              fill="none"
              stroke="url(#intentos-line-b)"
              strokeWidth="1.75"
            />
            <path
              d="M92 262 C 150 262, 175 210, 230 170"
              fill="none"
              stroke="url(#intentos-line-b)"
              strokeWidth="1.75"
            />
            <path
              d="M368 262 C 310 262, 285 210, 230 170"
              fill="none"
              stroke="url(#intentos-line-a)"
              strokeWidth="1.75"
            />

            {/* Secondary peer telemetry links */}
            <line
              x1="92"
              y1="78"
              x2="368"
              y2="78"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1"
              strokeDasharray="3 5"
            />
            <line
              x1="92"
              y1="262"
              x2="368"
              y2="262"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1"
              strokeDasharray="3 5"
            />

            {/* Central IntentOS intelligence hub */}
            <rect
              x="174"
              y="134"
              width="112"
              height="72"
              rx="16"
              fill="#09090b"
              stroke="rgba(56,189,248,0.55)"
              strokeWidth="1.5"
            />
            <circle cx="200" cy="170" r="12" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" strokeWidth="1.25" />
            <circle cx="200" cy="170" r="4" fill="#38bdf8" />
            <text x="220" y="166" fill="#f4f4f5" fontSize="13" fontWeight="600" fontFamily="system-ui, sans-serif">
              IntentOS
            </text>
            <text x="220" y="182" fill="#a1a1aa" fontSize="9.5" fontFamily="system-ui, sans-serif">
              Core Engine
            </text>

            {/* Top-left node: Products */}
            <g transform="translate(24, 48)">
              <rect
                width="136"
                height="56"
                rx="12"
                fill="rgba(24,24,27,0.92)"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              <circle cx="22" cy="28" r="5" fill="#38bdf8" />
              <text x="36" y="25" fill="#f4f4f5" fontSize="11.5" fontWeight="600" fontFamily="system-ui, sans-serif">
                Product Insights
              </text>
              <text x="36" y="40" fill="#a1a1aa" fontSize="9.5" fontFamily="system-ui, sans-serif">
                Revenue &amp; demand
              </text>
            </g>

            {/* Top-right node: Orders */}
            <g transform="translate(300, 48)">
              <rect
                width="136"
                height="56"
                rx="12"
                fill="rgba(24,24,27,0.92)"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              <circle cx="22" cy="28" r="5" fill="#818cf8" />
              <text x="36" y="25" fill="#f4f4f5" fontSize="11.5" fontWeight="600" fontFamily="system-ui, sans-serif">
                Order Operations
              </text>
              <text x="36" y="40" fill="#a1a1aa" fontSize="9.5" fontFamily="system-ui, sans-serif">
                Status &amp; readiness
              </text>
            </g>

            {/* Bottom-left node: Payments */}
            <g transform="translate(24, 236)">
              <rect
                width="136"
                height="56"
                rx="12"
                fill="rgba(24,24,27,0.92)"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              <circle cx="22" cy="28" r="5" fill="#f59e0b" />
              <text x="36" y="25" fill="#f4f4f5" fontSize="11.5" fontWeight="600" fontFamily="system-ui, sans-serif">
                Payment Signals
              </text>
              <text x="36" y="40" fill="#a1a1aa" fontSize="9.5" fontFamily="system-ui, sans-serif">
                Failures &amp; recovery
              </text>
            </g>

            {/* Bottom-right node: Fulfilment */}
            <g transform="translate(300, 236)">
              <rect
                width="136"
                height="56"
                rx="12"
                fill="rgba(24,24,27,0.92)"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />
              <circle cx="22" cy="28" r="5" fill="#10b981" />
              <text x="36" y="25" fill="#f4f4f5" fontSize="11.5" fontWeight="600" fontFamily="system-ui, sans-serif">
                Fulfilment Plan
              </text>
              <text x="36" y="40" fill="#a1a1aa" fontSize="9.5" fontFamily="system-ui, sans-serif">
                Prioritized dispatch
              </text>
            </g>
          </svg>
        </div>

        <div className="relative z-10 max-w-md space-y-2">
          <h2 className="text-xl font-semibold tracking-tight text-white">
            Connected commerce intelligence, built for operators.
          </h2>
          <p className="text-sm leading-relaxed text-zinc-400">
            Query live store performance, investigate payment and order exceptions, and coordinate fulfilment from one unified workspace.
          </p>
        </div>
      </div>
    </div>
  )
}
