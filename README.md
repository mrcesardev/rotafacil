# 🚚 RotaFácil

Roteirizador de entregas para operadores com **vários entregadores**, sem APIs pagas
(o Google Maps é opcional — veja [Google Maps](#google-maps-opcional)).
O operador recebe as localizações dos clientes no WhatsApp, cola no sistema, e o RotaFácil
divide as entregas entre os entregadores e monta a melhor ordem de cada rota. A meta é
menos quilômetros, menos tempo e menos combustível.

## O painel

O painel tem um **menu lateral**, com uma página para cada função:

| Menu | Endereço | O que tem |
|---|---|---|
| **Início** | `/painel` | Guia de **primeiros passos** para contas novas (o progresso vem dos dados da conta; dá para ocultar e reabrir em Configurações) e dashboard: números de hoje, progresso das rotas, o que precisa de atenção e gráficos do período (entregas por dia, pontualidade, entregas por entregador, km planejados), com comparação ao período anterior |
| **Operação do dia** | `/operacao` | Mapa, entregadores, novas entregas, atribuição e geração das rotas (aceita `?filtro=pending\|unassigned\|noloc\|done` e `?data=AAAA-MM-DD`) |
| **Entregas** | `/entregas` | Histórico de todos os dias: busca por cliente, telefone, endereço ou referência; filtros de período, situação e entregador; paginação e planilha. Os filtros ficam no endereço (`?de=&ate=&q=&situacao=&entregador=`), para compartilhar |
| **Entregadores** | `/entregadores` | Cadastro e desempenho dos últimos 30 dias |
| ↳ desempenho | `/entregador?id=N` | Um entregador: rota de hoje, indicadores do período (vs. anterior e vs. equipe), gráficos, posição na equipe e dia a dia com planilha |
| **Clientes** | `/clientes` | Busca, local salvo e exclusão de dados (LGPD) |
| **Relatórios** | `/relatorios` | Relatório completo por entregador, entregas longe do pino e planilha |
| **Equipe** | `/equipe` | Quem acessa o painel (dono / operador) |
| **Configurações** | `/configuracoes` | Base padrão, horário, tempo por entrega, fuso, LGPD e WhatsApp |

| **Plano e cobrança** | `/plano` | Situação da assinatura, planos, faturas e cancelamento (só o dono assina ou troca). Veja [Planos e cobrança](#planos-e-cobrança) |
| **Painel admin** | `/admin` | Só para a administração do RotaFácil (e-mails em `ADMIN_EMAILS`): contas, funil de ativação, uso, erros e sugestões. Veja [Coleta de dados e painel admin](#coleta-de-dados-e-painel-admin) |

No menu há também **Enviar sugestão**, para o usuário mandar uma ideia, um problema ou um elogio.

A **página inicial** (`/`) é a apresentação do produto (landing page), com botões para entrar ou criar conta; quem já está logado vê "Abrir painel".

O login fica em `/entrar` (`/entrar#criar-conta` abre direto no cadastro). Quem abre uma página sem estar logado é levado para lá e volta para a mesma página depois; sem página pedida, vai para o Início (`/painel`).

## Como funciona

O operador decide **quais entregas vão com cada entregador**. O sistema calcula a
**melhor ordem de cada rota, saindo do ponto onde aquele entregador está**.

1. **Cadastrar os entregadores.**
2. **Definir onde cada entregador está** (📍 Partida): cole a localização que ele mandou no WhatsApp
   ou marque no mapa. Se não houver, a rota sai da *base padrão* (opcional, em ⚙️ Configurar).
3. **Colar as localizações dos clientes**, uma por linha, já escolhendo o entregador ("Entregar com"),
   ou deixando sem entregador para distribuir depois. O sistema entende:
   - localização fixa compartilhada ou exportada (`localização: https://maps.google.com/?q=...`);
   - links do Google Maps, longos ou curtos (`maps.app.goo.gl`), Waze, Apple Maps, OpenStreetMap e `geo:`;
   - coordenadas soltas (`-23.5505, -46.6333`);
   - endereço em texto (geocodificado pelo OpenStreetMap; confira o pino no mapa).

   O texto antes do link vira o nome do cliente (`Maria - https://...`). Os pinos podem ser **arrastados** para corrigir o local.
4. **Distribuir:** troque o entregador de cada entrega pelo seletor, ou marque várias e clique em **Atribuir**.
5. **Gerar as rotas:**
   - **individual:** botão "Gerar rota" no card do entregador;
   - **todos:** "Gerar rotas de todos". Cada rota sai da posição do seu entregador.
6. **Enviar a rota no WhatsApp.** Cada entregador recebe um link próprio (não precisa de login) com o mapa,
   a ordem das paradas, a previsão de chegada, atalhos para **Google Maps / Waze**, e os botões
   **Entregue / Não entregue**. O link continua o mesmo quando a rota é recalculada.
7. **No meio do dia**, o entregador toca em **"Recalcular a partir de onde estou"**. O celular manda a posição
   do GPS e as paradas pendentes são reordenadas a partir dali. As já feitas mantêm a numeração.

## Google Maps (opcional)

Sem nada configurado, o RotaFácil usa só ferramentas abertas (OpenStreetMap, OSRM, VROOM).
Com o Google ligado, **a ordem das paradas, as previsões e o traçado vêm do Google**, que
costuma conhecer melhor as ruas de cidades pequenas.

**Quanto custa.** Cada rota é de um entregador, cobrada no SKU *Route Optimization – Single
Vehicle Routing*, **por parada** (não por rota): **5.000 paradas grátis por mês**. Recalcular uma
rota conta de novo as paradas pendentes. O RotaFácil conta as paradas enviadas no mês
(tabela `google_usage`) e, ao chegar em `GOOGLE_MAX_STOPS_MONTH` (padrão 5000), volta sozinho
para VROOM/OSRM ou o otimizador embutido. Se o Google falhar, acontece o mesmo.

**Links não gastam nada.** Links do Google Maps (inclusive `maps.app.goo.gl`), pinos do WhatsApp
e coordenadas são convertidos em latitude/longitude no próprio servidor e salvos no banco.
Só endereço escrito usa geocodificação: pelo Google se houver `GOOGLE_MAPS_API_KEY`
(10.000 grátis por mês), senão pelo Nominatim.

**Como ligar:**

1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto e ative o faturamento
   (é exigido mesmo dentro da faixa grátis). Em *Faturamento → Orçamentos e alertas*, crie um alerta
   (ex.: US$ 1) para ser avisado de qualquer cobrança.
2. Ative a **Route Optimization API** (e a **Geocoding API**, se quiser geocodificar endereços).
3. Em *IAM → Contas de serviço*, crie uma conta com o papel **Route Optimization Editor**
   e baixe uma chave JSON.
4. Na VPS, no `.env`: `GOOGLE_SERVICE_ACCOUNT_JSON=` com o conteúdo do JSON (de preferência em base64:
   `base64 -w0 conta.json`). Opcional: `GOOGLE_MAPS_API_KEY=` para endereços em texto
   (restrinja a chave à Geocoding API).
5. Reinicie a API. Ao gerar uma rota, o painel mostra "Google Maps, distâncias reais pelas ruas".

## Link do destinatário (o cliente marca onde quer receber)

Em vez de pedir a localização pelo WhatsApp, o operador pode mandar um **link único da entrega**:

1. No painel, em **"Pedir localização ao cliente"**, informe o nome (ou nº do pedido) e o WhatsApp do cliente
   e clique em **Criar link**. Para uma entrega que já existe, use o botão 🔗 na lista.
2. Clique em **Enviar no WhatsApp**. A mensagem já vai pronta com o link.
3. O cliente abre no celular e marca o local:
   - botão **"Usar minha localização atual"** (GPS), busca por endereço, ou toque no mapa;
   - arrasta o pino até a entrada certa;
   - escreve a referência ("apto 32, portão azul") e aceita o uso dos dados (LGPD).
4. No painel, a entrega passa de **⏳ aguardando cliente** para **✅ confirmado pelo cliente** sozinha
   (atualiza a cada 30 s). A referência aparece também para o entregador.
5. **Pelo mesmo link, o cliente acompanha a entrega:**
   - quando a rota é gerada: *"Saiu para entrega com Carlos · faltam 2 entregas antes da sua · previsão ≈ 14:20"*;
   - depois: *"Entregue às 14:23"*, ou *"Não conseguimos entregar"*.

Regras de segurança:
- o link só existe se o operador criou a entrega, e o token é aleatório (não dá para adivinhar);
- o cliente não vê observações internas nem as outras paradas da rota;
- depois que a encomenda sai para entrega, o cliente não consegue mais mudar o local;
- há limite de tentativas por IP.

## Relatórios por entregador

Em **📊** (no topo do painel), escolha o período (hoje, 7 ou 30 dias, este mês, mês passado ou datas livres).
A página mostra:

| Indicador | O que significa |
|---|---|
| **Entregas / sucesso** | Entregas que estavam na rota; sucesso = entregues ÷ (entregues + falhas) |
| **Km planejados** | Distância da rota gerada pelo operador. Recálculos do entregador no meio do dia não entram, porque cobrem só o trecho restante |
| **Km pelo GPS (estimado)** | Caminho do ponto de partida até onde o entregador marcou cada parada, na ordem em que marcou, com a **cobertura** (em quantas paradas o celular enviou o GPS) |
| **No horário** | Entregues até 15 min depois da previsão; atraso médio das demais |
| **Longe do pino** | Entregues a mais de 150 m do local cadastrado. Costuma indicar pino errado |

**Entregas longe do pino:** a mesma página lista cada entrega marcada a mais de 150 m do local cadastrado,
com um mapa do pino, de onde o entregador marcou e de um marcador arrastável. Para cada uma, o operador escolhe:

- **Usar local do GPS:** o local certo é onde o entregador marcou;
- **Ajustar no mapa:** arrasta o marcador até a entrada certa;
- **Pino estava certo:** por exemplo, o entregador marcou de longe.

Ao corrigir, o novo local vira o **local verificado** do cliente, e o próximo pedido dele já usa esse local.
As entregas pendentes dele que ainda estavam no pino antigo são corrigidas junto. A entrega concluída não muda:
o histórico continua como aconteceu, marcado como revisado.

Clicando num entregador aparece o **dia a dia** dele. O botão **Planilha (CSV)** baixa os dados diários
no formato do Excel e do Google Planilhas em português (`;` e vírgula decimal).

## Rodando localmente

Requer **Node.js 20+** e **PostgreSQL 14+**.

```bash
# banco (exemplo com o psql como superusuário)
createuser -P rotafacil            # senha: rotafacil
createdb -O rotafacil rotafacil

npm install
cp .env.example .env               # ajuste DATABASE_URL se precisar
npm start                          # http://localhost:3000 (migrações rodam sozinhas)
npm test                           # usa um schema temporário no mesmo banco
npm run demo                       # (com o servidor rodando) cria uma conta de demonstração
```

O `npm run demo` cria a conta **demo@rotafacil.local / demo1234**: 3 entregadores em Goiânia, uma semana
de entregas (hoje com metade pendente) e um link de cliente para testar. Ele não mexe em outras contas.

Sem OSRM e VROOM, o sistema usa o **otimizador embutido** com **distâncias estimadas**
(linha reta × fator de desvio urbano). Serve para testar e para operações pequenas.

## Modelo de dados

```
organizations ─┬─< users (dono | operador) ──< sessions (só o hash do token)
               ├─< drivers ──< driver_positions        (histórico de onde o entregador estava)
               │      └──< routes (1 por entregador/dia, link estável)
               │              └──< route_plans (versão 1, 2, 3… a cada geração/recálculo)
               │                      └──< route_stops (ordem + previsão de cada parada)
               ├─< customers ──< customer_places        (locais salvos, reaproveitados)
               │      └──< deliveries ── driver_id → drivers (atribuição do operador)
               └─< events                                (tudo que acontece, para relatórios)
```

**Regras de projeto:**
- **Isolamento entre clientes do SaaS:** toda tabela tem `org_id`, e nenhuma consulta cruza empresas.
  Entregas e locais salvos apontam para o cliente por `(customer_id, org_id)`, então o próprio banco
  recusa ligar uma entrega a um cliente de outra empresa.
- **Datas:** todo instante é `timestamptz` (UTC). `date` é o dia no **fuso da empresa** (configurável),
  e as previsões são mostradas no horário local dela.
- **Nada de histórico sobrescrito:** recalcular a rota cria uma nova versão, e posições, mudanças de status e
  atribuições ficam em `events`. Ao marcar uma entrega, o GPS do celular do entregador é guardado.
- **Rota e atribuição não divergem:** a view `current_stops` só considera uma parada da versão atual se a
  entrega ainda for daquele entregador.
- **Banco recusa dados inválidos:** `CHECK`s de status, coordenadas, papéis e coerência
  (ex.: entrega concluída sempre tem `completed_at`).
- **Migrações versionadas:** `src/migrations/NNN_*.sql`, aplicadas em ordem na inicialização,
  registradas em `schema_migrations`, com trava para dois servidores não migrarem juntos.

**Cliente recorrente (nome, telefone e local salvos):** em **"Entrega por cliente"**, digite o nome ou o telefone.
A lista mostra os clientes já cadastrados com o local salvo. Clique em um (ou use as setas e Enter) e ele vai
para a **fila**; a busca fica livre para o próximo. Quando terminar, **Adicionar todos à rota** cria as entregas
de uma vez (`POST /api/deliveries/customers`), no local salvo de cada cliente e com o entregador escolhido.
Quem está na fila sem local salvo recebe o link para marcar no mapa logo depois. Para pedir um local novo a um
cliente que já tem um, use o link da entrega na lista.

Como o cliente é encontrado, em ordem:
1. **Escolhido na busca** (`customer_id`): vale o que o operador escolheu.
2. **Telefone:** é a chave única por empresa (normalizado para `55 + DDD + número`, então
   `(62) 99988-7766` e `62999887766` são o mesmo cliente).
3. **Nome, quando não há telefone:** sem acento, maiúsculas ou espaços extras (`João  Conceição` = `joao conceicao`).
   Só reaproveita se houver **um único** cliente com esse nome. Com duas "Ana Paula", cria um cadastro novo,
   para não misturar o local de pessoas diferentes. Nesse caso, escolha a pessoa certa na busca.

Colar só o nome de um cliente conhecido em "Adicionar entregas" (ex.: `Maria Souza`) também usa o local salvo.
O local usado é o **verificado mais recente** (marcado pelo cliente no link ou corrigido pelo operador);
sem nenhum verificado, o último usado.

**LGPD:**
- O aceite do cliente guarda data e **versão do termo**.
- Os dados pessoais (nome, telefone, localização, observações) são apagados automaticamente depois do
  **prazo de retenção** da empresa (padrão 365 dias; a limpeza roda ao iniciar e a cada 6 h, ou com
  `npm run db:purge`). Ficam só os números agregados.
- Em ⚙️ Configurar → Clientes, o dono atende um **pedido de exclusão** de um cliente específico.
- Os eventos nunca guardam nome, telefone ou endereço.

## Produção: ruas reais (OSRM) + otimizador VROOM

> **Instalação passo a passo num servidor (com HTTPS, backup e firewall): veja [DEPLOY.md](DEPLOY.md).**
>
> **Com Vercel (páginas) + Supabase (banco) + VPS (API, OSRM e VROOM): veja [DEPLOY-VERCEL-SUPABASE.md](DEPLOY-VERCEL-SUPABASE.md).**

```bash
cp .env.example .env
./scripts/prepare-osrm.sh centro-oeste   # norte | nordeste | centro-oeste | sudeste | sul | brasil
docker compose up -d
```

- **OSRM** calcula tempos e distâncias pelas ruas do OpenStreetMap e desenha a rota no mapa.
- **VROOM** é o otimizador de rotas open source usado em produção por várias empresas.
- Se algum dos dois cair, o app volta sozinho para o modo simples.

**Servidor:** uma região (ex.: Sudeste) roda bem num VPS de 4 a 8 GB de RAM. O Brasil inteiro precisa
de cerca de 16 GB durante a preparação. Atualize o mapa de tempos em tempos rodando o script de novo.

### Atenção em produção
- **Tiles do mapa:** o servidor público do OpenStreetMap não permite uso comercial intenso. Configure
  `TILE_URL` com um provedor (MapTiler, Stadia, Protomaps…) ou hospede os seus.
- **Geocodificação de endereços:** o Nominatim público limita a 1 requisição/s. Para volume, hospede
  o seu e configure `NOMINATIM_URL`. Localizações fixas e links não usam geocodificação.
- Use HTTPS (`NODE_ENV=production` liga o cookie `Secure`). Sem HTTPS, o botão de GPS (entregador e cliente) não funciona.
- Atrás de proxy reverso (Caddy/Nginx), defina `TRUST_PROXY=1` para o limite por IP usar o IP real do cliente.
- **Satélite (opcional):** com `SATELLITE_TILE_URL`, os mapas ganham a opção "Satélite". Ela ajuda o cliente a achar a própria casa.

## WhatsApp automático (API oficial da Meta)

Com a **WhatsApp Cloud API**, as localizações chegam sozinhas como entregas do dia:

1. Crie um app na Meta for Developers e ative o WhatsApp.
2. No `.env`: `WHATSAPP_VERIFY_TOKEN` (um texto qualquer) e `WHATSAPP_APP_SECRET` (segredo do app).
3. Configure o webhook: `https://SEU-DOMINIO/webhooks/whatsapp` (campo `messages`).
4. No painel do RotaFácil, em ⚙️ Configurar, informe o `phone_number_id` do seu número.

As mensagens do tipo **localização** viram entregas com o nome do contato. Mensagens de texto com link
também são aproveitadas. Bibliotecas não oficiais (Baileys etc.) não são usadas porque o número pode ser banido.

## Planos e cobrança

Assinatura mensal cobrada pelo **Asaas**. O cliente escolhe Pix, boleto ou cartão na fatura. Os planos diferem só no **número de entregadores ativos**:

| Plano | Entregadores ativos | Preço (padrão) |
|---|---|---|
| Básico | até 2 | R$ 49/mês |
| Pro | até 10 | R$ 99/mês |
| Empresa | ilimitado | R$ 199/mês |

Os preços ficam em `src/billing.js` (ou em `PLAN_PRICES`).

- **Teste grátis de 7 dias**, com tudo do Pro, sem cartão. Quem assina durante o teste só paga a primeira fatura no último dia do teste.
- **Quando o teste acaba sem assinatura** (ou 7 dias depois de uma fatura vencida), a conta fica **bloqueada para novas operações**: não dá para lançar entregas, cadastrar entregadores nem gerar rotas (a API responde `402`). O histórico, os relatórios e as planilhas continuam abertos, e os links que entregador e cliente já receberam continuam funcionando. Localizações recebidas pelo WhatsApp continuam virando entregas, para nenhum pedido se perder.
- **Primeira fatura** (Pix/boleto): 3 dias de folga depois do fim do teste para compensar.
- **Trocar de plano** depende de haver um período já pago:
  - sem nada pago ainda (teste ou primeira fatura em aberto): troca na hora e a fatura em aberto é atualizada;
  - **upgrade** com o mês pago: gera uma cobrança avulsa com a diferença proporcional aos dias que faltam (mínimo de R$ 5, que é o mínimo do Asaas). O plano maior só entra quando o webhook confirma o pagamento; aí a assinatura passa a cobrar o valor novo;
  - **downgrade** com o mês pago: o plano atual vale até o fim do período pago, a assinatura já passa a cobrar o valor menor e o plano menor entra na virada;
  - com fatura vencida a troca fica bloqueada até regularizar.
  Para baixar de plano, o número de entregadores ativos precisa caber no novo limite.
- **Cancelar**: apaga a assinatura no Asaas; o acesso continua até o fim do período pago.
- **No admin** (botão Cobrança de cada conta): histórico de cobrança (eventos do Asaas e ajustes da administração, com quem fez) e **Conferir com o Asaas**, que lê as faturas e a assinatura da conta no Asaas e aplica o que o webhook não trouxe (`event_id` `resync:<cobrança>:<status>`, uma vez só por situação).
- **Estorno ou chargeback** de uma mensalidade: se for o período pago mais recente, ele deixa de contar (o pago vai até a véspera do vencimento daquela fatura) e a conta fica em atraso, com a mesma carência de 7 dias de uma fatura vencida. Chargeback contestado e ganho devolve o período. Estorno de um mês antigo, já coberto pelos seguintes, e estorno da diferença de um upgrade já aplicado só ficam registrados (o segundo gera um aviso no log para revisão).
- Uma faixa no topo do painel avisa quando o teste está acabando (3 dias), a fatura está pendente ou atrasada e quando a conta está bloqueada.
- O CPF/CNPJ vai direto para o Asaas e **não fica no nosso banco**.
- No painel admin: receita mensal (MRR), plano de cada conta e botões para **estender o teste** (+7 dias) ou **isentar** uma conta (parceiros, demonstração).

**Configurar:**
1. Crie a conta no Asaas (comece pelo sandbox) e gere a chave de API.
2. No `.env`: `ASAAS_API_KEY`, `ASAAS_ENV=sandbox` (ou `production`) e `ASAAS_WEBHOOK_TOKEN` (um texto secreto qualquer).
3. No Asaas, em Integrações → Webhooks, crie um webhook para `https://SEU-DOMINIO/webhooks/asaas` com o **mesmo token** e os eventos de cobrança (`PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_CHARGEBACK_DISPUTE`, `PAYMENT_AWAITING_CHARGEBACK_REVERSAL`) e de assinatura (`SUBSCRIPTION_DELETED`, `SUBSCRIPTION_INACTIVATED`). Eventos repetidos são ignorados (pelo `id` do evento).

Sem `ASAAS_API_KEY` a cobrança fica **desligada**: nada é bloqueado (bom para rodar localmente ou numa instalação própria). Para testar localmente sem o Asaas, há um Asaas de mentira:

```bash
node test/fake-asaas.js 4010 &
ASAAS_API_KEY=teste ASAAS_API_URL=http://localhost:4010/v3 ASAAS_WEBHOOK_TOKEN=tok npm start
```

> Todas as chamadas ao Asaas ficam em `asaasClient()` (`src/billing.js`): `POST /customers`, `POST /subscriptions` (`billingType: UNDEFINED`, `cycle: MONTHLY`), `PUT /subscriptions/{id}` com `updatePendingPayments`, `DELETE /subscriptions/{id}`, `POST /payments` e `DELETE /payments/{id}` (cobrança avulsa do upgrade, com `externalReference` `org:<id>:upgrade:<plano>`) e `GET /subscriptions/{id}/payments`. Confira no sandbox antes de ir para produção.

## Coleta de dados e painel admin

O próprio sistema coleta o necessário para melhorar o produto. **Nada vai para serviços de terceiros**, e nada sobre os clientes finais (destinatários) é guardado.

| O quê | Como | Guardado por |
|---|---|---|
| **Erros do servidor** | Toda resposta 500 e promessa rejeitada sem tratamento | 90 dias depois da última vez |
| **Erros do navegador** | `window.onerror` e `unhandledrejection` em todas as páginas, inclusive a do entregador e a do cliente (no máximo 5 por página aberta, limite por IP) | 90 dias depois da última vez |
| **Uso do painel** | Página aberta (`inicio`, `entregas`…) e algumas ações (`entregas.csv`, `entregas.busca`, `guia.ocultar`…) — só o nome, a conta e o usuário | 180 dias |
| **Sugestões** | Botão "Enviar sugestão" no menu | até apagar |

- Erros iguais são **agrupados** (mesma mensagem e mesmo local no código): o painel mostra quantas vezes aconteceu, em quantas contas, primeira e última vez. Um erro marcado como resolvido que volta a acontecer é **reaberto sozinho**.
- Antes de gravar, mensagens e stacks passam por uma limpeza que troca e-mails, telefones, coordenadas e tokens por marcadores (`[email]`, `[número]`, `[coord]`, `[token]`). Caminhos perdem ids e tokens (`/api/deliveries/:id`, `/e/:token`).
- As ações do negócio (entrega criada, rota gerada, entrega marcada pelo entregador…) já ficavam na tabela `events` e também alimentam o painel.

**Painel admin (`/admin`)**: defina `ADMIN_EMAILS=voce@exemplo.com` (vários separados por vírgula). Quem entra com um desses e-mails vê o item **Painel admin** no menu, com:
- **Visão geral**: contas, ativas em 7 dias e no período, entregas lançadas, erros abertos, sugestões novas; gráficos de contas ativas e novas por dia, entregas por dia, **funil de ativação** (contas criadas no período que chegaram a cada passo do guia de primeiros passos), páginas e funções mais usadas.
- **Contas**: todas as empresas com situação (ativa, configurando, parada, sem uso), progresso nos primeiros passos, usuários, entregadores, entregas, última atividade e erros abertos.
  Clicando no número de usuários aparecem os usuários da conta, com **Baixar backup** e **Excluir**.
- **Excluir usuário**: antes de apagar, o sistema envia por e-mail (para o usuário, com cópia oculta para o admin) um backup JSON do histórico; se o envio falhar, nada é apagado. Exige SMTP configurado (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`).
  - Se a empresa tem outros usuários: apaga o usuário, as sessões, os eventos, registros de uso e sugestões dele. Se ele era o único dono, o usuário mais antigo vira dono.
  - Se era o último usuário: apaga também todos os dados operacionais da empresa (entregas, clientes, entregadores, rotas, histórico) e cancela a assinatura no Asaas (se o Asaas falhar, nada é apagado). O backup inclui uma planilha CSV das entregas. Ficam só os registros financeiros: a linha da empresa (plano, situação da assinatura, ids do Asaas, marcada com `deleted_at`) e `billing_events`. A empresa some das listas e métricas do admin.
- **Erros**: agrupados, com detalhes e stack; marcar como resolvido/reabrir.
- **Sugestões**: com conta, usuário e e-mail para responder; marcar como lida.

## Estrutura

```
src/
  server.js            API (Express) + webhook do WhatsApp
  db.js                PostgreSQL (pool, transações, migrações versionadas)
  migrations/          esquema do banco, um arquivo por versão
  domain.js            fuso horário, eventos, clientes recorrentes, consultas, retenção LGPD
  planning.js          gera a versão nova da rota de um entregador
  reports.js           relatório por entregador (entregas, km, pontualidade)
  auth.js              senhas, sessões (hash) e papéis (dono/operador)
  location.js          leitura de links/coordenadas/endereços do WhatsApp
  signup.js            cadastro público de clientes por empresa (/<slug>/cadastro) e conferência
  recipient.js         área pública do destinatário (marcar local e acompanhar)
  telemetry.js         coleta própria: erros, uso do painel e sugestões (com limpeza de dados pessoais)
  admin.js             painel de administração do SaaS (ADMIN_EMAILS), exclusão de usuários
  mailer.js            envio de e-mail por SMTP (backup na exclusão)
  billing.js           planos, teste grátis, limites e assinatura pelo Asaas (+ webhook)
  routing/matrix.js    matriz de tempos/distâncias (OSRM ou estimativa)
  routing/heuristic.js otimizador embutido da ordem das paradas (inserção + 2-opt/or-opt)
  routing/crossing.js  pista dupla: parar de um lado e atravessar a pé (opcional)
  routing/optimizer.js escolhe VROOM ou embutido, calcula horários
public/                painel do operador, relatórios, página do entregador e do destinatário (Leaflet)
test/                  testes (node --test)
```

## Próximos passos sugeridos
- Janelas de horário por entrega ("só depois das 14h") e prioridade.
- Sugestão automática de distribuição (opcional) para quando o operador quiser ajuda.
- Perfis moto × carro (velocidades diferentes).
- Planos e cobrança (assinatura) para virar SaaS aberto (tabela `subscriptions`).
