import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth-session";
import { getSql } from "@/lib/db";
import {
  addDaysToIsoDate,
  DEFAULT_TIMEZONE,
  getTodayIsoDate,
  toIsoDateString,
} from "@/lib/format";

export interface CommitmentNotification {
  id: string;
  source: "payment" | "agenda";
  title: string;
  date: string;
  urgency: "vencido" | "hoy" | "proximo";
  isCritical: boolean;
  daysDiff: number;
  amount?: number;
  currency?: string;
  isFixedAmount?: boolean;
  itemType?: string;
  priority: string;
}

function diffDaysIso(targetIso: string, todayIso: string): number {
  const targetMs = Date.parse(`${targetIso}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  return Math.round((targetMs - todayMs) / 86_400_000);
}

export async function GET() {
  const ctx = await getAuthenticatedContext();
  if (!ctx) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  const sql = getSql();
  const today = getTodayIsoDate(DEFAULT_TIMEZONE);
  const nearEnd = addDaysToIsoDate(today, 3);

  const [paymentRows, agendaRows] = await Promise.all([
    sql`
      SELECT id, title, amount, currency, due_date, priority, status, is_fixed_amount
      FROM payments
      WHERE user_id = ${ctx.userId}
        AND status IN ('pendiente', 'en_proceso', 'vencido')
        AND due_date <= ${nearEnd}::date
      ORDER BY due_date ASC
      LIMIT 20
    `,
    sql`
      SELECT id, title, item_type, start_at, priority, status
      FROM agenda_items
      WHERE user_id = ${ctx.userId}
        AND status IN ('pendiente', 'en_proceso')
        AND (start_at AT TIME ZONE ${DEFAULT_TIMEZONE})::date <= ${nearEnd}::date
      ORDER BY start_at ASC
      LIMIT 20
    `,
  ]);

  const items: CommitmentNotification[] = [];

  for (const raw of paymentRows as Record<string, unknown>[]) {
    const date = toIsoDateString(String(raw.due_date));
    const daysDiff = diffDaysIso(date, today);
    const urgency: CommitmentNotification["urgency"] =
      daysDiff < 0 ? "vencido" : daysDiff === 0 ? "hoy" : "proximo";

    items.push({
      id: String(raw.id),
      source: "payment",
      title: String(raw.title),
      date,
      urgency,
      isCritical: daysDiff <= 3,
      daysDiff,
      amount: Number(raw.amount ?? 0),
      currency: String(raw.currency ?? "COP"),
      isFixedAmount:
        raw.is_fixed_amount === undefined ? true : Boolean(raw.is_fixed_amount),
      priority: String(raw.priority ?? "media"),
    });
  }

  for (const raw of agendaRows as Record<string, unknown>[]) {
    const date = toIsoDateString(String(raw.start_at));
    const daysDiff = diffDaysIso(date, today);
    const urgency: CommitmentNotification["urgency"] =
      daysDiff < 0 ? "vencido" : daysDiff === 0 ? "hoy" : "proximo";

    items.push({
      id: String(raw.id),
      source: "agenda",
      title: String(raw.title),
      date,
      urgency,
      isCritical: daysDiff <= 0,
      daysDiff,
      itemType: String(raw.item_type ?? "tramite"),
      priority: String(raw.priority ?? "media"),
    });
  }

  const urgencyRank: Record<CommitmentNotification["urgency"], number> = {
    hoy: 0,
    vencido: 1,
    proximo: 2,
  };

  items.sort((a, b) => {
    if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
    const rankDiff = urgencyRank[a.urgency] - urgencyRank[b.urgency];
    if (rankDiff !== 0) return rankDiff;
    return a.date.localeCompare(b.date);
  });

  const todayCount = items.filter((i) => i.urgency === "hoy").length;
  const overdueCount = items.filter((i) => i.urgency === "vencido").length;
  const nearCount = items.filter((i) => i.urgency === "proximo").length;
  const criticalCount = items.filter((i) => i.isCritical).length;
  const criticalPaymentCount = items.filter(
    (i) => i.isCritical && i.source === "payment"
  ).length;

  return NextResponse.json({
    today,
    items,
    totalCount: items.length,
    todayCount,
    overdueCount,
    nearCount,
    criticalCount,
    criticalPaymentCount,
  });
}
