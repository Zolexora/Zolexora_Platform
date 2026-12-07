import { Injectable, Logger } from '@nestjs/common'
import { createHmac, randomUUID } from 'node:crypto'
import { InjectQueue }        from '@nestjs/bull'
import { Queue }              from 'bull'
import { ConfigService }      from '@nestjs/config'
import { PrismaService }      from '../../prisma/prisma.service'
import { MSG91Service }       from '../../config/msg91.service'
import * as admin             from 'firebase-admin'
import sgMail                 from '@sendgrid/mail'
import { Controller, Get, Patch, Param, Query, Body, UseGuards, ParseUUIDPipe } from '@nestjs/common'
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger'
import { RolesGuard }  from '../auth/guards/index'
import { CurrentUser } from '../../common/decorators/index'
import { User }        from '@prisma/client'

export type NotifType =
  | 'booking_request' | 'booking_accepted' | 'booking_rejected'
  | 'rent_due'        | 'rent_paid'
  | 'maintenance_update' | 'agreement_ready'
  | 'kyc_verified'    | 'kyc_rejected' | 'payout_done'

type EmailTransport =
  | { kind: 'admincore'; url: string; productKey: string }
  | { kind: 'sendgrid'; fromEmail: string }
  | { kind: 'disabled' }

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!)
}

function safeEmailLink(value?: string): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name)
  private fbApp: admin.app.App | null = null
  private readonly emailTransport: EmailTransport

  constructor(
    @InjectQueue('notifications') private queue: Queue,
    private prisma:  PrismaService,
    private config:  ConfigService,
    private msg91:   MSG91Service,
  ) {
    const admincoreUrl = config.get<string>('ADMINCORE_EMAIL_ROUTER_URL')?.trim()
    const admincoreProductKey = config.get<string>('ADMINCORE_EMAIL_PRODUCT_KEY')?.trim()
    const sendgridApiKey = config.get<string>('SENDGRID_API_KEY')?.trim()
    const sendgridFromEmail = config.get<string>('SENDGRID_FROM_EMAIL')?.trim()
    const hasAdmincoreConfig = Boolean(admincoreUrl || admincoreProductKey)

    if (hasAdmincoreConfig && (!admincoreUrl || !admincoreProductKey)) {
      throw new Error('Admincore email routing requires both router URL and product key')
    }
    if (admincoreUrl && admincoreProductKey) {
      let parsed: URL
      try {
        parsed = new URL(admincoreUrl)
      } catch {
        throw new Error('ADMINCORE_EMAIL_ROUTER_URL must be the secure Admincore dispatch endpoint')
      }
      const host = parsed.hostname.toLowerCase()
      const loopback = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(host) || host.endsWith('.localhost')
      const localHttp = process.env.NODE_ENV === 'development' && parsed.protocol === 'http:' && loopback
      if ((!localHttp && parsed.protocol !== 'https:') || parsed.pathname !== '/api/email/dispatch' ||
          parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('ADMINCORE_EMAIL_ROUTER_URL must be the HTTPS /api/email/dispatch URL (HTTP loopback only in development)')
      }
      this.emailTransport = { kind: 'admincore', url: parsed.toString(), productKey: admincoreProductKey }
    } else if (sendgridApiKey || sendgridFromEmail) {
      if (!sendgridApiKey || !sendgridFromEmail) {
        throw new Error('Direct SendGrid email requires both SENDGRID_API_KEY and SENDGRID_FROM_EMAIL')
      }
      this.emailTransport = { kind: 'sendgrid', fromEmail: sendgridFromEmail }
      sgMail.setApiKey(sendgridApiKey)
    } else {
      this.emailTransport = { kind: 'disabled' }
      this.logger.warn('Email delivery is disabled; configure the Admincore email pair or both SendGrid keys in Infisical')
    }

    // Init Firebase Admin
    try {
      this.fbApp = admin.initializeApp({
        credential: admin.credential.cert({
          projectId:   config.get('FIREBASE_PROJECT_ID'),
          clientEmail: config.get('FIREBASE_CLIENT_EMAIL'),
          privateKey:  config.get('FIREBASE_PRIVATE_KEY')?.replace(/\\n/g, '\n'),
        }),
      })
    } catch { /* already initialised */ }

  }

  // ─── QUEUE NOTIFICATION (non-blocking) ───────────────────────────────────────

  async send(userId: string, type: NotifType, payload: Record<string, string> = {}) {
    const emailEventId = randomUUID()
    await this.queue.add('send', { userId, type, payload, emailEventId }, {
      attempts:  3,
      backoff:   { type: 'exponential', delay: 2000 },
      jobId: emailEventId,
      removeOnComplete: true,
    })
  }

  // ─── PROCESS QUEUED NOTIFICATION ────────────────────────────────────────────

  async processNotification(userId: string, type: NotifType, payload: Record<string, string>, emailEventId: string) {
    const user = await this.prisma.user.findUnique({
      where:  { id: userId },
      select: { fcmToken: true, phone: true, email: true, name: true },
    })
    if (!user) return

    const template = this.getTemplate(type, payload)

    // 1. Save to DB
    await this.prisma.notification.create({
      data: { userId, type, title: template.title, body: template.body, data: payload },
    })

    // 2. Push notification (FCM)
    if (user.fcmToken) {
      await this.sendPush(user.fcmToken, template.title, template.body, payload)
    }

    // 3. SMS for high-priority events
    if (['rent_due', 'rent_paid', 'booking_accepted', 'payout_done'].includes(type)) {
      await this.msg91.sendSMS(user.phone, `${template.title}: ${template.body}`)
    }

    // 4. Email for receipts / agreements
    if (user.email && ['rent_paid', 'agreement_ready'].includes(type)) {
      await this.sendEmail(user.email, user.name, template.title, template.body, payload, emailEventId)
    }
  }

  // ─── SEND FCM PUSH ────────────────────────────────────────────────────────────

  private async sendPush(fcmToken: string, title: string, body: string, data: Record<string, string>) {
    if (!this.fbApp) return
    try {
      await admin.messaging(this.fbApp).send({
        token: fcmToken,
        notification: { title, body },
        data,
        android: { priority: 'high', notification: { sound: 'default' } },
        apns:    { payload: { aps: { sound: 'default', badge: 1 } } },
      })
    } catch (err: any) {
      this.logger.warn(`FCM push failed: ${err?.message}`)
      // Token invalid — clear it
      if (err?.code === 'messaging/registration-token-not-registered') {
        await this.prisma.user.updateMany({
          where: { fcmToken }, data: { fcmToken: null },
        })
      }
    }
  }

  // ─── SEND EMAIL ───────────────────────────────────────────────────────────────

  private async sendEmail(to: string, name: string, subject: string, body: string, payload: Record<string, string>, emailEventId: string) {
    if (this.emailTransport.kind === 'disabled') return
    const receiptUrl = safeEmailLink(payload.receipt_url)
    const signingUrl = safeEmailLink(payload.signing_url)
    const safeName = escapeHtml(name)
    const safeBody = escapeHtml(body)
    const links = [
      receiptUrl ? `Download Receipt: ${receiptUrl}` : undefined,
      signingUrl ? `Sign Agreement: ${signingUrl}` : undefined,
    ].filter((link): link is string => Boolean(link))
    const text = [`Hi ${name},`, '', body, ...links, '', 'Rent & Stay · www.rentandstay.in · support@rentandstay.in'].join('\n')
    const html = `
      <div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:20px">
        <h2 style="color:#0F6E56">Rent &amp; Stay</h2>
        <p>Hi ${safeName},</p>
        <p>${safeBody}</p>
        ${receiptUrl ? `<p><a href="${escapeHtml(receiptUrl)}" style="background:#0F6E56;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none">Download Receipt</a></p>` : ''}
        ${signingUrl ? `<p><a href="${escapeHtml(signingUrl)}" style="background:#0F6E56;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none">Sign Agreement</a></p>` : ''}
        <hr style="margin:20px 0;border:none;border-top:1px solid #eee">
        <p style="font-size:12px;color:#aaa">Rent &amp; Stay · www.rentandstay.in · support@rentandstay.in</p>
      </div>`

    if (this.emailTransport.kind === 'admincore') {
      try {
        const emailPayload = {
          product: 'rentoeasy',
          to: [to],
          subject,
          html_content: html,
          text_content: text,
        }
        const idempotencyKey = createHmac('sha256', this.emailTransport.productKey)
          .update(emailEventId)
          .digest('hex')
        const response = await fetch(this.emailTransport.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Product-Key': this.emailTransport.productKey,
            'Idempotency-Key': idempotencyKey,
          },
          redirect: 'error',
          body: JSON.stringify(emailPayload),
          signal: AbortSignal.timeout(35_000),
        })
        const result = response.ok
          ? await response.json().catch(() => null) as { success?: unknown; status?: unknown } | null
          : null
        if (response.ok && result?.success === true && result.status === 'sent') {
          this.logger.log('Email accepted by Admincore product=rentoeasy')
        } else {
          this.logger.warn(`Admincore email outcome status=${response.status} result=${String(result?.status ?? 'unconfirmed')}; no automatic retry`)
        }
      } catch (err: unknown) {
        this.logger.warn(`Admincore email request outcome is unknown error_type=${err instanceof Error ? err.name : 'unknown'}; no automatic retry`)
      }
      return
    }

    try {
      await sgMail.send({
        to,
        from: { email: this.emailTransport.fromEmail, name: 'Rent & Stay' },
        subject,
        html,
        text,
      })
    } catch (err: unknown) {
      this.logger.warn(`SendGrid email failed error_type=${err instanceof Error ? err.name : 'unknown'}`)
    }
  }

  // ─── NOTIFICATION TEMPLATES ───────────────────────────────────────────────────

  private getTemplate(type: NotifType, p: Record<string, string>): { title: string; body: string } {
    const templates: Record<NotifType, { title: string; body: string }> = {
      booking_request:    { title: 'New Booking Request',    body: `${p.tenantName ?? 'A tenant'} has requested to book your property.` },
      booking_accepted:   { title: 'Booking Accepted! 🎉',   body: `Your booking for ${p.propertyTitle ?? 'the property'} has been accepted. Please sign the agreement.` },
      booking_rejected:   { title: 'Booking Not Available',  body: `Your booking request for ${p.propertyTitle ?? 'the property'} was not accepted. ${p.reason ?? ''}` },
      rent_due:           { title: 'Rent Due 📅',            body: `₹${p.amount ?? ''} rent is due on ${p.dueDate ?? 'the 1st'}. Pay now to avoid late fees.` },
      rent_paid:          { title: 'Rent Paid ✅',           body: `₹${p.amount ?? ''} received for ${p.period ?? 'this month'}. Receipt attached.` },
      maintenance_update: { title: 'Maintenance Update',     body: `Your request "${p.title ?? ''}" status: ${p.status ?? 'updated'}.` },
      agreement_ready:    { title: 'Agreement Ready to Sign',body: `Your rent agreement for ${p.propertyTitle ?? 'the property'} is ready. Sign now to confirm your booking.` },
      kyc_verified:       { title: 'Verification Complete ✅', body: `Your ${p.docType ?? 'document'} has been verified successfully.` },
      kyc_rejected:       { title: 'Verification Failed',    body: `Your ${p.docType ?? 'document'} verification failed. ${p.reason ?? 'Please re-upload.'}`},
      payout_done:        { title: 'Payout Processed 💰',    body: `₹${p.amount ?? ''} has been transferred to your bank account.` },
    }
    return templates[type] ?? { title: 'Rent & Stay', body: 'You have a new notification.' }
  }

  // ─── GET USER NOTIFICATIONS ───────────────────────────────────────────────────

  async getNotifications(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit
    const [data, total, unreadCount] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where: { userId }, skip, take: limit, orderBy: { createdAt: 'desc' },
      }),
      this.prisma.notification.count({ where: { userId } }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ])
    return { data, total, page, limit, totalPages: Math.ceil(total / limit), unreadCount }
  }

  async markRead(userId: string, notifId?: string) {
    if (notifId) {
      await this.prisma.notification.updateMany({
        where: { id: notifId, userId }, data: { readAt: new Date() },
      })
    } else {
      // Mark all as read
      await this.prisma.notification.updateMany({
        where: { userId, readAt: null }, data: { readAt: new Date() },
      })
    }
    return { message: 'Notifications marked as read' }
  }
}

// ─── CONTROLLER ──────────────────────────────────────────────────────────────

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Get my notifications (with unread count)' })
  get(@CurrentUser() user: User, @Query('page') page?: string) {
    return this.svc.getNotifications(user.id, Number(page ?? 1))
  }

  @Patch('read')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  markAllRead(@CurrentUser() user: User) {
    return this.svc.markRead(user.id)
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one notification as read' })
  markOneRead(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.markRead(user.id, id)
  }
}
