# Changelog

Todas as mudanças relevantes do RotaFácil ficam registradas aqui.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e as versões seguem o
[Versionamento Semântico](https://semver.org/lang/pt-BR/):

- **MAJOR** (`2.0.0`): mudança que quebra algo para quem já usa (API, fluxo, dados).
- **MINOR** (`1.1.0`): funcionalidade nova, sem quebrar o que existe.
- **PATCH** (`1.0.1`): correção de erro.

Enquanto a versão começar com `0.`, o sistema está em pré-lançamento (cobrança ainda no sandbox do Asaas).
A `1.0.0` marca o lançamento com cobrança real.

## [Não lançado]

## [0.12.0] - 2027-01-02

### Adicionado
- Editar cliente na tela Clientes: nome, WhatsApp, local no mapa e referência. O local novo vale para as próximas entregas.
- Página pública de cadastro de clientes de cada empresa, em `/<slug>/cadastro`: nome, WhatsApp, localização e aceite (LGPD).
  - O endereço é criado a partir do nome da empresa; o dono pode mudar ou desligar a página em Configurações.
  - Em Clientes: link para copiar ou enviar pelo WhatsApp.
  - Telefone que já é de um cliente não altera o cadastro: vira um pedido para a empresa aceitar ou recusar.

### Corrigido
- Na implantação com Vercel + VPS, o limite de tentativas por IP contava todos os clientes como um só, porque o Caddy
  trocava o IP do cliente pelo da Vercel (`deploy/Caddyfile.api`; reinicie o Caddy ao atualizar).

## [0.11.0] - 2027-01-01

### Adicionado
- Cobrança no painel admin: botão **Cobrança** em cada conta mostra plano, situação da assinatura, pago até, upgrade
  pendente, ids do Asaas e o histórico (eventos do Asaas e ajustes da administração).
  - **Conferir com o Asaas**: lê as faturas e a assinatura no Asaas e aplica o que o webhook não trouxe (pagamento,
    atraso, estorno, chargeback, assinatura apagada). Cada situação entra uma vez só; cada conferência fica registrada.
  - Isentar, tirar a isenção e estender o teste ficam no histórico com o e-mail de quem fez.
- Configuração "Em pista dupla, pode parar de um lado e atravessar a pé" (desligada por padrão; precisa do OSRM).
  A rota escolhe de que lado parar em cada entrega, e o link do entregador navega até esse lado e avisa para atravessar.

### Corrigido
- Conta bloqueada (teste acabou, sem assinatura em dia) ainda conseguia operar por alguns caminhos. Agora também ficam
  bloqueados: lançar pela fila de clientes, localizar endereço, editar entregador, editar entrega (menos status e
  observação), gerar o link do cliente, revisar pino e criar entregas pelo WhatsApp.
- Continua liberado o que fecha o que já está na rua (status da entrega, links do entregador e do cliente), a limpeza
  (excluir entrega, arquivar entregador, excluir cliente) e a própria cobrança.
- Novo teste percorre todas as rotas de escrita com a conta bloqueada: rota nova sem bloqueio faz o teste falhar.
- Estorno ou chargeback de mensalidade não tirava o acesso: o período continuava pago. Agora o período estornado deixa
  de contar e a conta fica em atraso (carência de 7 dias a partir do novo fim do pago). Chargeback contestado e ganho
  devolve o período. Novos eventos no webhook do Asaas: `PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`,
  `PAYMENT_CHARGEBACK_DISPUTE` e `PAYMENT_AWAITING_CHARGEBACK_REVERSAL`.
- A rota não começa mais pelo ponto mais distante quando dá praticamente no mesmo começar por quem está perto.
  Vale para Google, VROOM e otimizador embutido; ajuste com `NEAR_FIRST_WEIGHT` (padrão 1; 0 desliga).

## [0.10.0] - 2026-12-12

### Adicionado
- Quantidade de entregas por destinatário: uma parada com N entregas, sem precisar lançar o cliente N vezes.
  - Colar do WhatsApp: formato `nome - quantidade link` (ex.: `Maria - 3 https://maps.app.goo.gl/…`); sem quantidade vale 1.
    `Maria Souza - 2` (sem link) usa o local salvo do cliente.
  - Fila de clientes: botões − / + em cada cliente; escolher o mesmo cliente de novo soma uma entrega.
  - Editar entrega: campo de quantidade. A quantidade aparece na lista, no mapa, no histórico, no CSV e no link do entregador.
- Google Maps opcional (desligado se não houver credenciais no `.env`):
  - Otimização de rota pela Route Optimization API, com cota mensal de paradas (`GOOGLE_MAX_STOPS_MONTH`, padrão 5000);
    se o Google falhar ou a cota acabar, volta para VROOM/OSRM.
  - Endereços em texto buscados no Google Geocoding (`GOOGLE_MAPS_API_KEY`), com o Nominatim de reserva.

### Alterado
- Recalcular a rota gera uma rota nova só com as entregas pendentes, numeradas de 1 a n. As já concluídas
  (entregue / não entregue) saem da sequência, mas continuam no link do entregador (em "Concluídas") e nos relatórios.

## [0.9.0] - 2026-12-12

Primeira versão numerada. Reúne tudo o que foi feito até aqui.

### Roteirização e operação
- Roteirização com vários entregadores sem APIs pagas (OSRM para distâncias e VROOM para otimizar).
- Rota individual por entregador, saindo de onde ele está, com histórico de versões da rota.
- Link do entregador (`/e/:token`) com a rota do dia e marcação de entregue/não entregue com GPS.
- Link do destinatário (`/r/:token`): o cliente marca o local no mapa e acompanha a entrega.
- Revisão de entregas finalizadas longe do pino.
- Cliente recorrente por nome ou telefone, com o local salvo.
- Fila de clientes: escolher vários na busca e adicionar todos de uma vez.

### Painel (SaaS)
- Design system novo, diálogos próprios no lugar de `prompt`/`confirm`.
- Menu lateral com uma página por função: Início com gráficos, Operação do dia, Entregas, Entregadores,
  Clientes, Relatórios, Equipe, Plano e cobrança, Configurações.
- Página de Entregas com histórico de todos os dias, busca e filtros.
- Página de desempenho do entregador (`/entregador?id=N`).
- Relatórios de km e entregas por entregador.
- Guia de primeiros passos no Início para contas novas.
- Landing page em `/`; o Início do painel passou para `/painel`.
- Versão do sistema no rodapé do menu e em `/api/health` e `/api/config`.

### Planos e cobrança
- Teste grátis de 7 dias e assinatura pelo Asaas (webhook com token).
- Troca de plano: upgrade cobra a diferença proporcional antes de liberar; downgrade vale no próximo ciclo.
- Reassinar com período já pago não libera plano maior; faturas avulsas aparecem na lista.

### Administração
- Coleta própria de erros, uso e sugestões, com painel admin.
- Exclusão de usuários pelo painel admin, com backup dos dados enviado por e-mail (SMTP).

### Infraestrutura
- Banco PostgreSQL com migrações versionadas (`src/migrations`).
- Implantação: páginas na Vercel, banco no Supabase, API + OSRM + VROOM na VPS (Docker Compose + Caddy).
- Script de instalação da VPS e script de demonstração (`npm run demo`).
- Limpeza automática de dados vencidos (LGPD).

[Não lançado]: https://github.com/mrcesardev/rotafacil/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/mrcesardev/rotafacil/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/mrcesardev/rotafacil/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/mrcesardev/rotafacil/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/mrcesardev/rotafacil/releases/tag/v0.9.0
