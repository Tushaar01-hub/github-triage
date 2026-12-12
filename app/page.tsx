import { TriageDashboard } from "../components/TriageDashboard";

export const dynamic = "force-dynamic";

export default function Home() {
  const defaultRepo = process.env.NEXT_PUBLIC_DEFAULT_REPO?.trim() ?? "";
  return (
    <main>
      <TriageDashboard defaultRepo={defaultRepo} />
    </main>
  );
}
