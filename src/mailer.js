'use strict';
/**
 * Envio de e-mail por SMTP (qualquer provedor: Brevo, Resend, Amazon SES, Gmail…).
 * Variáveis: SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASS, SMTP_SECURE (true na porta 465),
 * MAIL_FROM ("RotaFácil <nao-responda@seudominio.com.br>").
 */
const nodemailer = require('nodemailer');

class MailError extends Error {
  constructor(message) { super(message); this.status = 503; }
}

const configured = () => !!(process.env.SMTP_HOST && process.env.MAIL_FROM);

let transport = null;
let transportKey = '';
function getTransport() {
  const port = Number(process.env.SMTP_PORT || 587);
  const key = [process.env.SMTP_HOST, port, process.env.SMTP_USER, process.env.SMTP_SECURE].join('|');
  if (!transport || key !== transportKey) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
    transportKey = key;
  }
  return transport;
}

/** Envia o e-mail; lança MailError se o SMTP não estiver configurado ou recusar. */
async function send({ to, bcc, subject, text, attachments }) {
  if (!configured()) throw new MailError('O envio de e-mail ainda não foi configurado neste servidor (SMTP_HOST e MAIL_FROM).');
  try {
    return await getTransport().sendMail({ from: process.env.MAIL_FROM, to, bcc, subject, text, attachments });
  } catch (e) {
    throw new MailError(`Não foi possível enviar o e-mail (${e.message}).`);
  }
}

/** Só para testes: troca o transporte (ex.: { jsonTransport: true }) e devolve o anterior. */
function setTransportForTests(options) {
  transport = options ? nodemailer.createTransport(options) : null;
  transportKey = [process.env.SMTP_HOST, Number(process.env.SMTP_PORT || 587), process.env.SMTP_USER, process.env.SMTP_SECURE].join('|');
}

module.exports = { send, configured, MailError, setTransportForTests };
