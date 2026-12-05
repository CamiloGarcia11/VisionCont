"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  CreditCard,
  X,
} from "lucide-react";
import type { CommitmentNotification } from "@/app/api/notifications/route";
import { useToast } from "@/components/ui/toast";
import { formatDateShort, formatPaymentAmount } from "@/lib/format";

interface NotificationsPayload {
  today: string;
  items: CommitmentNotification[];
  totalCount: number;
  todayCount: number;
  overdueCount: number;
  nearCount: number;
  criticalCount: number;
  criticalPaymentCount: number;
}

function getUrgencyLabel(item: CommitmentNotification): string {
  if (item.urgency === "hoy") return "Hoy";
  if (item.urgency === "vencido") {
    const abs = Math.abs(item.daysDiff);
    return abs === 1 ? "Venció ayer" : `Vencido (${abs}d)`;
  }
  if (item.daysDiff === 1) return "Mañana";
  return `En ${item.daysDiff} días`;
}

function playToneSequence(ctx: AudioContext, isCritical: boolean): void {
  const now = ctx.currentTime;
  const notes = isCritical
    ? [
        { freq: 880, start: 0, dur: 0.12 },
        { freq: 1174.66, start: 0.13, dur: 0.14 },
        { freq: 880, start: 0.34, dur: 0.12 },
        { freq: 1174.66, start: 0.47, dur: 0.18 },
      ]
    : [
        { freq: 659.25, start: 0, dur: 0.13 },
        { freq: 880, start: 0.14, dur: 0.18 },
      ];

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isCritical ? "triangle" : "sine";
    osc.frequency.setValueAtTime(n.freq, now + n.start);

    gain.gain.setValueAtTime(0.0001, now + n.start);
    gain.gain.exponentialRampToValueAtTime(0.18, now + n.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + n.start);
    osc.stop(now + n.start + n.dur + 0.02);
  }
}

function triggerNotificationSound(isCritical: boolean): () => void {
  if (typeof window === "undefined") return () => {};
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return () => {};

  let cleanedUp = false;
  let ctx: AudioContext | null = null;

  const cleanup = () => {
    cleanedUp = true;
    window.removeEventListener("pointerdown", onFirstGesture, true);
    window.removeEventListener("keydown", onFirstGesture, true);
  };

  const onFirstGesture = () => {
    if (cleanedUp || !ctx) return;
    cleanup();
    void ctx
      .resume()
      .then(() => {
        if (ctx && ctx.state === "running") {
          playToneSequence(ctx, isCritical);
        }
      })
      .catch(() => {});
  };

  try {
    ctx = new AudioCtx();
    if (ctx.state === "running") {
      playToneSequence(ctx, isCritical);
    } else {
      void ctx
        .resume()
        .then(() => {
          if (!cleanedUp && ctx && ctx.state === "running") {
            cleanup();
            playToneSequence(ctx, isCritical);
          }
        })
        .catch(() => {});

      window.addEventListener("pointerdown", onFirstGesture, {
        once: true,
        capture: true,
      });
      window.addEventListener("keydown", onFirstGesture, {
        once: true,
        capture: true,
      });
    }
  } catch {
    // AudioContext no disponible o bloqueado
  }

  return cleanup;
}

export function NotificationsBell() {
  const router = useRouter();
  const { showToast } = useToast();

  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NotificationsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const hasPlayedEntrySoundRef = useRef(false);
  const cleanupSoundRef = useRef<(() => void) | null>(null);

  const fetchNotifications = useCallback(
    async (onEntry = false) => {
      try {
        const res = await fetch("/api/notifications", { cache: "no-store" });
        if (!res.ok) return;
        const payload = (await res.json()) as NotificationsPayload;
        setData(payload);

        if (onEntry && payload.totalCount > 0) {
          if (!hasPlayedEntrySoundRef.current) {
            hasPlayedEntrySoundRef.current = true;
            cleanupSoundRef.current?.();
            cleanupSoundRef.current = triggerNotificationSound(
              (payload.criticalCount ?? 0) > 0
            );
          }

          const storageKey = `visioncont_notified_${payload.today}`;
          const alreadyNotified =
            typeof window !== "undefined" &&
            window.sessionStorage.getItem(storageKey) === "1";

          if (!alreadyNotified) {
            window.sessionStorage.setItem(storageKey, "1");
            const parts: string[] = [];
            if (payload.todayCount > 0) {
              parts.push(`${payload.todayCount} para hoy`);
            }
            if (payload.nearCount > 0) {
              parts.push(`${payload.nearCount} próximo(s)`);
            }
            if (payload.overdueCount > 0) {
              parts.push(`${payload.overdueCount} vencido(s)`);
            }

            const hasCritical = (payload.criticalCount ?? 0) > 0;
            const hasCriticalPayments =
              (payload.criticalPaymentCount ?? 0) > 0;

            showToast({
              variant: hasCritical
                ? "error"
                : payload.todayCount > 0 || payload.overdueCount > 0
                ? "warning"
                : "info",
              title: hasCriticalPayments
                ? "¡Alerta crítica de pagos!"
                : hasCritical
                ? "¡Compromisos críticos!"
                : "Compromisos cercanos",
              description: `Tienes ${parts.join(" · ")}.`,
              durationMs: hasCritical ? 10000 : 6500,
              actionLabel: "Ver ahora",
              onAction: () => setOpen(true),
            });
          }
        }
      } catch {
        // Silencioso en caso de red temporalmente desconectada
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) void fetchNotifications(true);
    }, 0);

    const onFocus = () => void fetchNotifications(false);
    const onRefreshEvent = () => void fetchNotifications(false);

    window.addEventListener("focus", onFocus);
    window.addEventListener("visioncont:refresh-notifications", onRefreshEvent);

    const interval = window.setInterval(() => {
      void fetchNotifications(false);
    }, 5 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cleanupSoundRef.current?.();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(
        "visioncont:refresh-notifications",
        onRefreshEvent
      );
      window.clearInterval(interval);
    };
  }, [fetchNotifications]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const totalCount = data?.totalCount ?? 0;
  const criticalCount = data?.criticalCount ?? 0;
  const hasCritical = criticalCount > 0;
  const hasUrgent =
    (data?.todayCount ?? 0) > 0 || (data?.overdueCount ?? 0) > 0;

  return (
    <div ref={panelRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) {
            setLoading(true);
            void fetchNotifications(false);
          }
        }}
        aria-label="Notificaciones de compromisos"
        aria-expanded={open}
        className={`relative flex h-10 w-10 items-center justify-center rounded-xl border transition-all duration-200 cursor-pointer ${
          open
            ? "border-[#141534] bg-[#141534] text-white"
            : hasCritical
            ? "border-red-300 bg-red-50 text-red-700 hover:border-red-400 hover:bg-red-100"
            : totalCount > 0
            ? "border-[#141534]/15 bg-[#FAF8F2] text-[#141534] hover:border-[#141534]/35 hover:bg-[#EBE8DF]"
            : "border-[var(--border-subtle)] bg-white text-[#585A74] hover:bg-[#F4F2EB] hover:text-[#141534]"
        }`}
      >
        <Bell className="h-4.5 w-4.5" />
        {totalCount > 0 && (
          <span
            className={`absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-bold shadow-xs ${
              hasCritical
                ? "bg-red-600 text-white ring-2 ring-white animate-pulse"
                : hasUrgent
                ? "bg-[#D5DD54] text-[#141534] ring-2 ring-white"
                : "bg-[#141534] text-white ring-2 ring-white"
            }`}
          >
            {totalCount > 9 ? "9+" : totalCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-[calc(100vw-1.5rem)] sm:w-96 max-w-[400px] overflow-hidden rounded-2xl border border-[#141534]/12 bg-white shadow-[var(--shadow-modal)] z-50">
          <div
            className={`flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3 ${
              hasCritical ? "bg-red-50/80" : "bg-[#FAF8F2]"
            }`}
          >
            <div className="min-w-0">
              <p className="font-heading text-sm font-bold text-[#141534]">
                Compromisos y recordatorios
              </p>
              <p className="text-[11px] text-[#585A74]">
                Hoy y próximos 3 días
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Cerrar notificaciones"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#585A74] hover:bg-[#EBE8DF] hover:text-[#141534] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {data && data.totalCount > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] bg-white px-4 py-2">
              {criticalCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <AlertTriangle className="h-3 w-3" />
                  {criticalCount} crítico(s)
                </span>
              )}
              {data.todayCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#D5DD54]/45 px-2.5 py-0.5 text-[11px] font-bold text-[#141534]">
                  <Clock className="h-3 w-3" />
                  {data.todayCount} hoy
                </span>
              )}
              {data.nearCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#E9E7F7] px-2.5 py-0.5 text-[11px] font-semibold text-[#141534]">
                  {data.nearCount} próximo(s)
                </span>
              )}
              {data.overdueCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-700">
                  <AlertCircle className="h-3 w-3" />
                  {data.overdueCount} vencido(s)
                </span>
              )}
            </div>
          )}

          <div className="max-h-80 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {loading && !data ? (
              <p className="px-4 py-6 text-center text-xs text-[#585A74]">
                Cargando compromisos...
              </p>
            ) : !data || data.items.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
                <CheckCircle2 className="h-7 w-7 text-emerald-600" />
                <p className="text-xs font-semibold text-[#141534]">
                  Todo al día
                </p>
                <p className="text-[11px] text-[#585A74]">
                  No tienes pagos ni compromisos pendientes para los próximos 3
                  días.
                </p>
              </div>
            ) : (
              data.items.map((item) => {
                const badgeStyle = item.isCritical
                  ? "bg-red-600 text-white font-bold"
                  : item.urgency === "hoy"
                  ? "bg-[#D5DD54] text-[#141534] font-bold"
                  : item.urgency === "vencido"
                  ? "bg-red-50 text-red-700 border border-red-200 font-semibold"
                  : "bg-[#E9E7F7] text-[#141534] font-semibold";

                return (
                  <button
                    key={`${item.source}-${item.id}`}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      router.push(
                        item.source === "payment"
                          ? `/pagos?search=${encodeURIComponent(item.title)}`
                          : `/agenda?search=${encodeURIComponent(item.title)}`
                      );
                    }}
                    className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors cursor-pointer ${
                      item.isCritical
                        ? "border-l-4 border-l-red-600 bg-red-50/45 hover:bg-red-50/80"
                        : "hover:bg-[#FAF8F2]"
                    }`}
                  >
                    <div
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                        item.isCritical
                          ? "bg-red-600 text-white"
                          : item.source === "payment"
                          ? "bg-[#141534] text-[#D5DD54]"
                          : "bg-[#EBE8DF] text-[#141534]"
                      }`}
                    >
                      {item.isCritical ? (
                        <AlertTriangle className="h-4 w-4" />
                      ) : item.source === "payment" ? (
                        <CreditCard className="h-4 w-4" />
                      ) : (
                        <CalendarDays className="h-4 w-4" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-xs font-semibold text-[#141534]">
                          {item.title}
                        </p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${badgeStyle}`}
                        >
                          {item.isCritical
                            ? `CRÍTICO · ${getUrgencyLabel(item)}`
                            : getUrgencyLabel(item)}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#585A74]">
                        {item.source === "payment"
                          ? `${formatPaymentAmount({
                              amount: item.amount ?? 0,
                              currency: item.currency || "COP",
                              is_fixed_amount: item.isFixedAmount ?? true,
                            })} · `
                          : ""}
                        {formatDateShort(item.date)}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
