import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { getDB, type Checkin, type DB, type Habit } from "../db";
import {
  addDays,
  countByDate,
  countInWeek,
  parseDate,
  today,
  weekDays,
  weekStart,
  weekStreak,
} from "../week";
import { page } from "../parts/page";
import { habitForm, type HabitInput } from "../parts/habit-form";
import { weekday, weekStrip } from "../parts/week-strip";
import { celebrate } from "../parts/celebrate";
import { undoToast } from "../parts/undo-toast";
import { goTo, PageCommands } from "../page-commands";

const HISTORY_WEEKS = 12;
const TOAST_MS = 4_000;
const weekLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/**
 * One habit: its recent weeks, its settings, and deleting it.
 * Route: /habits/:key
 */
export class MHabitPage extends MElement {
  static tagName = "m-habit-page";

  private db!: DB;
  private unsubscribe: (() => void) | undefined;
  private habit: Habit | null | undefined;
  /** This habit's registrations, oldest first. */
  private checkins: Checkin[] = [];
  private toast: { message: string; onUndo: () => void } | undefined;
  private toastTimer: number | undefined;
  private commands = new PageCommands();

  private get habitKey(): string {
    return this.getAttribute("habit-key") ?? "";
  }

  async connectedCallback() {
    this.db = await getDB();
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.db.subscribe(() => void this.load());
    await this.load();
  }

  disconnectedCallback() {
    this.commands.clear();
    this.unsubscribe?.();
    clearTimeout(this.toastTimer);
  }

  private async load() {
    const habit = await this.db.table("habits").include("checkins").get(this.habitKey);
    this.habit = habit ?? null;
    this.checkins = (habit?.checkins ?? []).sort((a, b) =>
      (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    this.render();
  }

  private get dates(): string[] {
    return this.checkins.map((checkin) => checkin.date);
  }

  private register = async (habit: Habit, date: string, button?: HTMLElement) => {
    const before = countInWeek(this.dates, weekStart(date));
    const goalMet = before < habit.timesPerWeek && before + 1 >= habit.timesPerWeek;
    if (button) {
      celebrate(button, { step: before + 1, goalMet });
    }
    const key = crypto.randomUUID();
    await this.db.table("checkins").set(key, {
      habitId: habit._key,
      date,
      createdAt: new Date().toISOString(),
    });
    clearTimeout(this.toastTimer);
    this.toast = {
      message: goalMet ? "Weekly goal met!" : `${before + 1}/${habit.timesPerWeek} that week`,
      onUndo: () => {
        void this.db.table("checkins").delete(key);
        this.hideToast();
      },
    };
    this.toastTimer = window.setTimeout(() => this.hideToast(), TOAST_MS);
    this.render();
  };

  /** Remove the latest registration on `date`. */
  private unregister = async (date: string) => {
    const latest = this.checkins.filter((checkin) => checkin.date === date).at(-1);
    if (latest) {
      await this.db.table("checkins").delete(latest._key);
    }
  };

  private hideToast() {
    clearTimeout(this.toastTimer);
    this.toast = undefined;
    this.render();
  }

  private save = async ({ name, timesPerWeek }: HabitInput) => {
    await this.db.table("habits").set(this.habitKey, { name, timesPerWeek });
  };

  private deleteHabit = async () => {
    if (!confirm(`Delete "${this.habit?.name}" and everything registered for it?`)) {
      return;
    }
    const checkins = this.db.table("checkins");
    for (const checkin of this.checkins) {
      await checkins.delete(checkin._key);
    }
    await this.db.table("habits").delete(this.habitKey);
    goTo("/");
  };

  private renderHistory(habit: Habit, currentDate: string) {
    const thisWeek = weekStart(currentDate);
    const counts = countByDate(this.dates);
    const starts = Array.from({ length: HISTORY_WEEKS }, (_, index) =>
      addDays(thisWeek, -7 * index));
    return html`
      <ol class="history">
        <li class="history-week" aria-hidden="true">
          <span></span>
          <div class="week-strip" data-compact>
            ${weekDays(thisWeek).map((date) => html`
              <span class="history-day-name">${weekday.format(parseDate(date))}</span>`)}
          </div>
          <span></span>
        </li>
        ${starts.map((start) => {
          const count = countInWeek(this.dates, start);
          return html`
            <li class="history-week">
              <span class="history-label">${weekLabel.format(parseDate(start))}</span>
              ${weekStrip({
                days: weekDays(start),
                counts,
                today: currentDate,
                onAdd: (date, button) => void this.register(habit, date, button),
                onRemove: (date) => void this.unregister(date),
                compact: true,
              })}
              <span class="history-count" ?data-met=${count >= habit.timesPerWeek}>
                ${count}/${habit.timesPerWeek}
              </span>
            </li>
          `;
        })}
      </ol>
    `;
  }

  private renderHabit(habit: Habit) {
    const currentDate = today();
    const count = countInWeek(this.dates, weekStart(currentDate));
    const streak = weekStreak(this.dates, habit.timesPerWeek, currentDate);
    return html`
      <div class="habit-layout">
      <dl class="readout habit-readout">
        <div ?data-met=${count >= habit.timesPerWeek}>
          <dt>This week</dt><dd>${count}/${habit.timesPerWeek}</dd>
        </div>
        <div><dt>${streak === 1 ? "Week" : "Weeks"} streak</dt><dd>${streak}</dd></div>
        <div><dt>All time</dt><dd>${this.checkins.length}</dd></div>
      </dl>
      <section class="section habit-history">
        <h2>Last ${HISTORY_WEEKS} weeks</h2>
        ${this.renderHistory(habit, currentDate)}
      </section>
      <section class="section habit-settings">
        <h2>Settings</h2>
        ${habitForm({ habit, onChange: (input) => void this.save(input) })}
      </section>
      <section class="section habit-delete">
        <button type="button" class="quiet-button" data-tone="destructive"
          @click=${() => void this.deleteHabit()}>Delete habit</button>
      </section>
      </div>
      ${undoToast(this.toast)}
    `;
  }

  private render() {
    const back = { href: "/", label: "All habits" };
    if (!this.habit) {
      render(page({ title: "Habit not found", back, content: html`` }), this);
      return;
    }
    const habit = this.habit;
    const todayButton = () =>
      this.querySelector<HTMLElement>(".history-week:first-child .day[data-today]") ?? undefined;
    this.commands.set([
      { id: "today", group: habit.name, keywords: "register done check",
        label: "Add today", run: () => void this.register(habit, today(), todayButton()) },
      { id: "remove-today", group: habit.name, keywords: "undo remove",
        label: "Remove one from today", run: () => void this.unregister(today()) },
      { id: "delete", group: habit.name, keywords: "remove", label: "Delete habit",
        run: () => void this.deleteHabit() },
    ]);
    const thisWeek = weekStart(today());
    // Oldest week first, so the hero's bars read left to right like the calendar.
    const weeks = Array.from({ length: HISTORY_WEEKS }, (_, index) =>
      Math.min(1, countInWeek(this.dates, addDays(thisWeek, -7 * (HISTORY_WEEKS - 1 - index))) /
        habit.timesPerWeek));
    render(
      page({
        title: habit.name,
        label: `$ streaks --last ${HISTORY_WEEKS}w`,
        bars: weeks,
        back,
        content: this.renderHabit(habit),
      }),
      this,
    );
  }
}
