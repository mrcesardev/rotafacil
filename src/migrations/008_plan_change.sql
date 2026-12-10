-- Troca de plano com assinatura já paga.
--
-- Upgrade: gera uma cobrança avulsa da diferença proporcional aos dias que
-- faltam do período pago. O plano maior só entra quando o Asaas confirma o
-- pagamento (webhook). Enquanto isso fica guardado em upgrade_*.
--
-- Downgrade: o plano atual continua até o fim do período pago; a assinatura no
-- Asaas já passa a cobrar o valor menor e next_plan entra na virada.

ALTER TABLE organizations
  ADD COLUMN next_plan            text CHECK (next_plan IN ('basico', 'pro', 'empresa')),
  ADD COLUMN upgrade_plan         text CHECK (upgrade_plan IN ('basico', 'pro', 'empresa')),
  ADD COLUMN upgrade_payment_id   text,
  ADD COLUMN upgrade_value        numeric(12, 2),
  ADD COLUMN upgrade_invoice_url  text;
