import { resolveAppLocale } from '@/config/locale';
import { redirect } from '@/i18n/navigation';

/** 首页不再停留落地页，直接进画布列表（保留当前语言前缀）。 */
export default async function HomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale: rawLocale } = await params;
  redirect({ href: '/canvas', locale: resolveAppLocale(rawLocale) });
}