import { Teach } from "@/ui/teach";

export const metadata = {
  title: "Teach by example",
  description: "Give FORGE last month's files and the report you made. It works out the rule, asks when two rules fit, and hands you a tool for next month.",
};

export default function Page() {
  return <Teach showcase={process.env.FORGE_MODE?.trim() === "showcase"} />;
}
