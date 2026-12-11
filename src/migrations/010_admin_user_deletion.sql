-- Exclusão de usuários pelo painel admin.
--
-- Quando o último usuário de uma empresa é excluído, os dados operacionais da
-- empresa são apagados, mas a linha em organizations fica como registro
-- financeiro (plano, assinatura e ids do Asaas), junto com billing_events.
-- deleted_at marca essas empresas; elas saem das listas e métricas do admin.
ALTER TABLE organizations ADD COLUMN deleted_at timestamptz;
