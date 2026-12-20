// Hmelj — SMTP connection options shared by sending (smtpClient.js) and the
// account wizard's connection test (accounts.js). Its own module because
// smtpClient.js already imports accounts.js.

/**
 * Where and how to connect, for every SMTP transport (sending, and the
 * account wizard's test in accounts.js).
 *
 * requireTLS: on 587 nodemailer used STARTTLS only if the server offered it,
 * and someone in the path can delete that offer — the password then goes out
 * in the clear. Now a server that does not offer it is an error. Port 25 and
 * a relay on this machine are left alone: unencrypted is normal there.
 *
 * Timeouts: nodemailer waits up to two minutes for a connection and ten for a
 * stalled socket, which is how long Send sat there against a dead server.
 */
export function smtpConnection(host, port, secure) {
  const local = /^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(String(host || ''));
  return {
    host,
    port,
    secure,
    requireTLS: !secure && +port !== 25 && !local,
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 120_000,
  };
}
