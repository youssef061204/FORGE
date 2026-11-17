"use client";
/**
 * Shows notifications tools send (notify.send) while any FORGE page is open,
 * and raises a system notification if the person allowed it in the browser.
 * Nothing leaves the computer: the event comes from FORGE's own server.
 */
import Link from "next/link";
import { useEffect, useState } from "react";

type Note = { id: string; title: string; text: string };

export function Notifier({ showcase }: { showcase: boolean }) {
  const [notes, setNotes] = useState<Note[]>([]);
  useEffect(() => {
    if (showcase) return;
    const es = new EventSource("/api/events");
    es.addEventListener("notification", (e) => {
      const n = JSON.parse((e as MessageEvent).data) as Note;
      setNotes((all) => [...all.slice(-3), n]);
      setTimeout(() => setNotes((all) => all.filter((x) => x.id !== n.id)), 8000);
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(n.title, { body: n.text });
      } catch {
        /* the page toast is enough */
      }
    });
    return () => es.close();
  }, [showcase]);
  if (!notes.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 grid w-[min(360px,calc(100vw-32px))] gap-2" role="status" aria-live="polite">
      {notes.map((n) => (
        <div key={n.id} className="rounded-xl border border-steel/40 bg-iron/95 p-3 shadow-lg backdrop-blur">
          <p className="text-[13px] font-semibold text-paper">{n.title}</p>
          <p className="mt-0.5 text-[13px] text-dim">{n.text}</p>
          <div className="mt-1 flex gap-3 text-[12px]">
            <Link href="/connectors" className="text-amber hover:underline">
              All notifications
            </Link>
            {typeof Notification !== "undefined" && Notification.permission === "default" && (
              <button className="text-faint hover:text-paper" onClick={() => void Notification.requestPermission()}>
                Also show system notifications
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
