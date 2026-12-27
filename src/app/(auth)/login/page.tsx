// page.tsx
'use client'

import { useState } from 'react'
// Rimuovi useRouter, non serve per il successo se gestito dal server
// import { useRouter } from 'next/navigation' 
import { toast } from 'sonner'
import Link from 'next/link'
import { unstable_rethrow } from 'next/navigation'
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { loginAction } from '@/actions/auth'
import { AuthBrandedShell } from '@/components/auth/AuthBrandedShell'
import { PasswordInput } from '@/components/auth/PasswordInput'

export default function LoginPage() {
  // const router = useRouter() // Non serve più
  const [loading, setLoading] = useState(false)

  async function handleLogin(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setLoading(true)
    const formData = new FormData(e.currentTarget)
    try {
      const result = await loginAction(formData)

      if (result?.error) {
        toast.error("Errore Login", {
          description: result.error
        })
      }
      // NESSUN ELSE: Se è andato tutto bene, il server sta già facendo il redirect.
      // Non fare router.push o router.refresh qui, causano l'errore del token!
    } catch (error) {
      unstable_rethrow(error)
      toast.error("Errore Login", {
        description: "Impossibile completare l'accesso. Riprova tra qualche istante."
      })
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthBrandedShell>
      <Card className="w-full max-w-sm border-slate-200/80 bg-white/90 shadow-lg backdrop-blur-sm">
        <CardHeader>
          <CardTitle className="text-2xl">Accedi</CardTitle>
          <CardDescription>Inserisci le tue credenziali per entrare.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" name="email" type="email" placeholder="m@example.com" required />
            </div>
            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                <Link
                  href="/auth/forgot-password"
                  prefetch={false}
                  className="text-xs text-slate-500 underline underline-offset-2 hover:text-slate-700"
                >
                  Password dimenticata?
                </Link>
              </div>
              <PasswordInput id="password" name="password" required autoComplete="current-password" />
            </div>
            <Button className="w-full" type="submit" disabled={loading}>
              {loading ? "Accesso in corso..." : "Accedi"}
            </Button>
          </form>
        </CardContent>
        <CardFooter>
            <p className="text-xs text-center text-gray-500 w-full">
                Accesso su invito — contatta un amministratore se ti serve un account.
            </p>
        </CardFooter>
      </Card>
    </AuthBrandedShell>
  )
}