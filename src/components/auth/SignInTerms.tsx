import Link from 'next/link'
import { publicHref, publicLocale } from '@/lib/marketing/public-locale'

const words = {
  en: { agreement: 'By signing in or creating an account, you agree to the', terms: 'Xprout Terms of Service', read: 'Read the', privacy: 'Privacy Policy' },
  pt: { agreement: 'Ao entrar ou criar uma conta, você aceita os', terms: 'Termos de Serviço do Xprout', read: 'Leia a', privacy: 'Política de Privacidade' },
  es: { agreement: 'Al iniciar sesión o crear una cuenta, aceptas los', terms: 'Términos del Servicio de Xprout', read: 'Consulta la', privacy: 'Política de Privacidad' },
}

export default function SignInTerms({ language, className }: { language: string; className: string }) {
  const locale = publicLocale(language) ?? 'en'
  const text = words[locale]
  return <p className={className}>
    {text.agreement}{' '}
    <Link className="underline underline-offset-2" href={publicHref('/terms', locale)} target="_blank" rel="noopener">{text.terms}</Link>.
    {' '}{text.read}{' '}
    <Link className="underline underline-offset-2" href={publicHref('/privacy', locale)} target="_blank" rel="noopener">{text.privacy}</Link>.
  </p>
}
