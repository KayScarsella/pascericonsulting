'use client'

import { useState, type ComponentProps } from 'react'
import { Eye, EyeOff } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@core/utils'

type PasswordInputProps = Omit<ComponentProps<'input'>, 'type'>

/**
 * Password field with an accessible show/hide toggle.
 * Matches auth form Input styling; no change to submit/auth behavior.
 */
export function PasswordInput({ className, id, disabled, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false)
  const toggleLabel = visible ? 'Nascondi password' : 'Mostra password'

  return (
    <div className="relative">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={cn('pr-10', className)}
        {...props}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        onClick={() => setVisible((v) => !v)}
        aria-label={toggleLabel}
        aria-pressed={visible}
      >
        {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
      </Button>
    </div>
  )
}
