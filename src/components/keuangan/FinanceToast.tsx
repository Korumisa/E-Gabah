import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { readDisplayPrefs } from '@/features/settings/app-settings'
import { AlertCard } from '@/components/ui/AlertCard'

type Tone = 'success' | 'danger' | 'info'

function inferTone(message: string): Tone {
  const m = message.toLowerCase()
  if (
    /gagal|error|periksa|tidak|batal|tolak|ditolak|invalid|izin/.test(m)
  ) {
    return 'danger'
  }
  if (/menunggu|diajukan|info|catatan/.test(m)) return 'info'
  return 'success'
}

let audio: AudioContext | null = null

/** Bunyi pendek: naik bila berhasil, rendah bila gagal. */
function playFeedback(tone: Tone) {
  if (!readDisplayPrefs().soundFeedback) return
  try {
    audio ??= new AudioContext()
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    const now = audio.currentTime
    osc.frequency.setValueAtTime(tone === 'danger' ? 220 : 660, now)
    if (tone !== 'danger') osc.frequency.setValueAtTime(880, now + 0.08)
    gain.gain.setValueAtTime(0.08, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2)
    osc.connect(gain).connect(audio.destination)
    osc.start(now)
    osc.stop(now + 0.2)
  } catch {
    // Perangkat tanpa audio: pesan di layar sudah cukup.
  }
}

/** Umpan balik aksi — AlertCard di atas drawer/overlay agar selalu terlihat. */
export function FinanceToast({
  message,
  tone,
}: {
  message: string | null
  tone?: Tone
}) {
  const resolvedTone = tone ?? (message ? inferTone(message) : 'info')

  useEffect(() => {
    if (message) playFeedback(resolvedTone)
  }, [message, resolvedTone])

  if (!message || typeof document === 'undefined') return null
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[100] flex justify-center px-3 sm:top-4 sm:justify-end sm:px-5">
      <div className="pointer-events-auto w-full max-w-md motion-rise">
        <AlertCard tone={resolvedTone}>{message}</AlertCard>
      </div>
    </div>,
    document.body,
  )
}
