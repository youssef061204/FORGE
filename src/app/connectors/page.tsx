import { ConnectorsPage } from "@/ui/connectors";

export const metadata = { title: "Connectors" };

export default function Page() {
  return <ConnectorsPage showcase={process.env.FORGE_MODE?.trim() === "showcase"} />;
}
