import Link from "next/link";

export default function NotFound() {
  return (
    <div className="max-w-[40rem] py-10">
      <h1 className="text-2xl font-semibold">Not in the log</h1>
      <p className="mt-2 text-sm text-muted">No cycle or page matches this address. Cycle IDs come from the bot&apos;s log, so check the link against the Cycles list.</p>
      <Link href="/cycles" className="mt-5 inline-flex min-h-11 items-center text-sm text-primary underline-offset-4 hover:underline">
        Back to All Cycles
      </Link>
    </div>
  );
}
