// "/rapport/:id": a saved analysis. The map opens at its address with the same roof, panels and settings.
import type { PageProps } from "northstack";
import Hometown from "../../components/Hometown";

export default function ReportPage({ params }: PageProps<{ id: string }>) {
  return <Hometown key={params.id} reportId={params.id} />;
}
