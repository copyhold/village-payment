import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../auth-context'

interface PaymentRequest {
  familyNumber: string
  surname: string
  amount: number
  description: string
}

interface PendingApproval {
  transactionId: number
  familyNumber: string
  amount: number
  secondsLeft: number
  notificationSent: boolean
}

interface PaymentRequestFormProps {
  onTransactionUpdated?: () => void
}

export function PaymentRequestForm({ onTransactionUpdated }: PaymentRequestFormProps) {
  const { user } = useAuth()
  const [formData, setFormData] = useState<PaymentRequest>({
    familyNumber: '',
    surname: '',
    amount: 0,
    description: ''
  })
  const [isLoading, setIsLoading] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null)
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null)
  const onTransactionUpdatedRef = useRef(onTransactionUpdated)
  onTransactionUpdatedRef.current = onTransactionUpdated

  // Poll transaction status every 3s while awaiting parent approval
  useEffect(() => {
    if (!pendingApproval) return

    const txId = pendingApproval.transactionId
    const txAmount = pendingApproval.amount

    const countdownInterval = setInterval(() => {
      setPendingApproval((prev) =>
        prev ? { ...prev, secondsLeft: Math.max(0, prev.secondsLeft - 1) } : null
      )
    }, 1000)

    const pollStatus = async () => {
      try {
        const res = await fetch(`/api/vendor/transaction-status/${txId}`, {
          credentials: 'include',
        })
        if (!res.ok) return
        const data = await res.json()
        const tx = data.transaction
        if (!tx || tx.status === 'pending') return

        setPendingApproval(null)
        if (tx.status === 'approved') {
          setMessage({
            type: 'success',
            text: tx.timeout_occurred
              ? `Payment of ₪${txAmount.toFixed(2)} auto-approved (5-minute timeout reached).`
              : `Payment of ₪${txAmount.toFixed(2)} approved by parent!`,
          })
        } else if (tx.status === 'declined') {
          setMessage({
            type: 'error',
            text: `Payment of ₪${txAmount.toFixed(2)} was declined by parent${
              tx.decline_reason ? `: ${tx.decline_reason}` : '.'
            }`,
          })
        }
        onTransactionUpdatedRef.current?.()
      } catch (err) {
        console.error('Error polling transaction status:', err)
      }
    }

    const pollInterval = setInterval(pollStatus, 3000)

    return () => {
      clearInterval(countdownInterval)
      clearInterval(pollInterval)
    }
  }, [pendingApproval?.transactionId])

  const handleFamilyNumberBlur = async () => {
    if (!formData.familyNumber.trim()) return

    setIsLoading(true)
    try {
      const response = await fetch('/api/vendor/family-info', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          family_number: formData.familyNumber,
        })
      })

      if (response.ok) {
        const data = await response.json()
        if (data.surname) {
          setFormData(prev => ({ ...prev, surname: data.surname }))
        }
      }
    } catch (error) {
      console.error('Error fetching cached surname:', error)
    } finally {
      setIsLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user) return

    setIsSubmitting(true)
    setMessage(null)

    const submittedAmount = formData.amount
    const submittedFamilyNumber = formData.familyNumber

    try {
      const response = await fetch('/api/vendor/payment-request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          family_number: formData.familyNumber,
          surname: formData.surname,
          amount: formData.amount,
          description: formData.description
        })
      })

      const data = await response.json()

      if (response.ok) {
        if (data.requires_approval) {
          setPendingApproval({
            transactionId: data.transaction_id,
            familyNumber: submittedFamilyNumber,
            amount: submittedAmount,
            secondsLeft: data.approval_timeout || 300,
            notificationSent: Boolean(data.notification_sent),
          })
          setMessage({
            type: 'info',
            text: data.message || 'Awaiting parent approval...',
          })
        } else {
          setMessage({
            type: 'success',
            text: `Payment of ₪${submittedAmount.toFixed(2)} approved automatically!`,
          })
        }

        setFormData({
          familyNumber: '',
          surname: '',
          amount: 0,
          description: ''
        })
        onTransactionUpdated?.()
      } else {
        setMessage({ type: 'error', text: data.error || 'Failed to submit payment request' })
      }
    } catch {
      setMessage({ type: 'error', text: 'Network error occurred' })
    } finally {
      setIsSubmitting(false)
    }
  }

  const formatCountdown = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {pendingApproval && (
        <div className="p-4 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold">Awaiting Parent Approval</span>
            <span className="font-mono text-sm bg-amber-200 px-2 py-0.5 rounded">
              Auto-approve in {formatCountdown(pendingApproval.secondsLeft)}
            </span>
          </div>
          <p className="text-sm">
            Family #{pendingApproval.familyNumber} — <strong>₪{pendingApproval.amount.toFixed(2)}</strong>
            {!pendingApproval.notificationSent && (
              <span className="block text-xs text-amber-700 mt-1">
                Notification could not be delivered via ntfy; parent can still approve on the Family Dashboard.
              </span>
            )}
          </p>
        </div>
      )}

      <div>
        <label htmlFor="familyNumber" className="block text-sm font-medium text-gray-700 mb-2">
          Family Number *
        </label>
        <input
          type="text"
          id="familyNumber"
          required
          value={formData.familyNumber}
          onChange={(e) => setFormData(prev => ({ ...prev, familyNumber: e.target.value }))}
          onBlur={handleFamilyNumberBlur}
          className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
          placeholder="Enter family number"
        />
        {isLoading && (
          <div className="mt-1 text-sm text-gray-500">Checking saved surname...</div>
        )}
      </div>

      <div>
        <label htmlFor="surname" className="block text-sm font-medium text-gray-700 mb-2">
          Surname *
        </label>
        <input
          type="text"
          id="surname"
          required
          value={formData.surname}
          onChange={(e) => setFormData(prev => ({ ...prev, surname: e.target.value }))}
          className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
          placeholder="Enter family surname"
        />
      </div>

      <div>
        <label htmlFor="amount" className="block text-sm font-medium text-gray-700 mb-2">
          Amount (₪) *
        </label>
        <input
          type="number"
          id="amount"
          required
          min="0.01"
          step="0.01"
          value={formData.amount || ''}
          onChange={(e) => setFormData(prev => ({ ...prev, amount: parseFloat(e.target.value) || 0 }))}
          className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
          placeholder="0.00"
        />
      </div>

      <div>
        <label htmlFor="description" className="block text-sm font-medium text-gray-700 mb-2">
          Description (Optional)
        </label>
        <input
          type="text"
          id="description"
          value={formData.description}
          onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
          className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
          placeholder="Brief description of the purchase"
        />
      </div>

      {message && (
        <div className={`p-3 rounded-md text-sm ${
          message.type === 'success'
            ? 'bg-green-50 border border-green-200 text-green-800'
            : message.type === 'info'
            ? 'bg-blue-50 border border-blue-200 text-blue-800'
            : 'bg-red-50 border border-red-200 text-red-800'
        }`}>
          {message.text}
        </div>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-medium py-2 px-4 rounded-md transition-colors"
      >
        {isSubmitting ? 'Submitting...' : 'Submit Payment Request'}
      </button>
    </form>
  )
}
