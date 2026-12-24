import { notFound, redirect } from 'next/navigation';

export default async function WebsiteJourneyPage({
  params,
}: {
  params: Promise<{ version: string }>;
}) {
  const { version } = await params;
  if (!/^[1-7]$/.test(version)) notFound();
  redirect(`/presentation/2?websiteVersion=${version}#part-two`);
}
