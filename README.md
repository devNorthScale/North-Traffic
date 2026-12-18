# Painel de Tráfego

Painel para o gestor de tráfego acompanhar gasto e conversões das campanhas do Meta Ads, por campanha, conjunto, anúncio
e **página de destino**. Só consulta: não cria nem altera campanha.

- Node 24, Fastify, SQLite (do próprio Node), sem etapa de build. Mesma base do app MindRenew.
- Login único: uma senha para a equipe.
- Os tokens do Meta ficam cifrados no banco e nunca voltam para a tela.
- Visual no estilo do Atlas (menu lateral, tema escuro ou claro conforme o sistema). As fontes vêm do Google Fonts;
  sem acesso a ele, a tela usa as fontes do sistema.

## Rodar no PC

Dê dois cliques em `iniciar.bat`. Ele instala as dependências na primeira vez, sobe o painel e abre
`http://localhost:4330`.

Na primeira vez, copie `.env.example` para `.env`. Com `DEMO_DATA=1` o painel abre com contas "Exemplo" de números
inventados. A senha de entrada é a de `INITIAL_PASSWORD`; se ficar vazia, o painel gera uma e mostra uma única vez na
janela preta. O `.env` e a pasta `data` (banco e chave dos tokens) ficam fora do repositório.
Feche a janela preta para parar.

Testes: `npm test`.

## Como o gestor configura

1. **Ajustes › Entrar com Facebook** (se o botão estiver ativado no servidor): clicar, autorizar na tela do Facebook
   e voltar ao painel já conectado. Sem o botão: **Conectar o Meta**, colar o token e clicar em Conectar; a tela tem o
   passo a passo de como gerar o token.
2. Marcar as contas de anúncio que quer acompanhar. Ao marcar, o painel carrega os últimos 60 dias da conta.
3. Pronto: o painel busca os números sozinho a cada 30 minutos. O botão **Atualizar agora** força na hora.

Entrou uma conta nova? Se a mesma pessoa (ou o mesmo usuário do sistema) já enxerga a conta no Meta, basta
**Atualizar lista de contas**. Se for de outra pessoa ou de outro negócio, conecte de novo: o painel aceita várias conexões.

### Os dois jeitos de conectar

| | Entrar com Facebook | Token colado |
|---|---|---|
| O gestor faz | Clica e autoriza | Cola um texto longo |
| Quem prepara | Quem cuida do servidor, uma vez (abaixo) | Um administrador do negócio gera o token |
| Validade | Cerca de 60 dias; o painel avisa 7 dias antes e tem o botão **Reconectar** | Não vence |
| O que enxerga | As contas que aquela pessoa enxerga no Facebook | As contas atribuídas ao usuário do sistema |

Os dois convivem. Para um painel que ninguém precisa lembrar de renovar, o token de usuário do sistema continua sendo
o mais tranquilo; o botão é o mais fácil de começar.

### Ativar o botão "Entrar com Facebook" (uma vez)

1. Em developers.facebook.com, abra o aplicativo do negócio (o mesmo usado para gerar tokens) ou crie um do tipo "Empresa".
2. Adicione o produto **Login do Facebook** e, nas configurações dele, cadastre em "URIs de redirecionamento do OAuth
   válidos" o endereço que a tela de Ajustes mostra em *Prefere um botão "Entrar com Facebook"?* — em produção é
   `https://SEU-ENDEREÇO/api/meta/callback`.
3. Em Configurações › Básico, copie o **ID do aplicativo** e a **Chave secreta** para o `.env` do painel
   (`META_APP_ID` e `META_APP_SECRET`) e confira o `PUBLIC_URL`.
4. Reinicie o painel (`systemctl restart painel-trafego` na VPS). O botão aparece em Ajustes.

O que é bom saber, pelas regras do Meta (elas mudam; confirme no painel do aplicativo):

- O painel pede só a permissão `ads_read` (leitura).
- Enquanto o aplicativo não passar pela **Análise do App** do Meta para `ads_read`, o botão funciona apenas para quem
  tem função no aplicativo (administrador, desenvolvedor ou testador). Para liberar a qualquer pessoa, é preciso pedir
  o acesso avançado, o que exige verificação da empresa.
- Se o aplicativo usar "Login do Facebook para Empresas", crie lá uma configuração com `ads_read` e ponha o ID dela em
  `META_LOGIN_CONFIG_ID`.
- No PC, abra o painel por `http://localhost:4330` (é o que o `iniciar.bat` faz): o Facebook aceita `localhost` como
  retorno em modo de desenvolvimento.

### O token

- É de um **usuário do sistema** do Gerenciador de Negócios, com a permissão `ads_read` e as contas de anúncio atribuídas
  com "Ver desempenho". Não precisa de permissão de escrita.
- Se o Meta recusar o acesso (token revogado ou vencido), a conexão fica marcada com erro e o painel avisa no topo.
  **Reconectar** (ou **Trocar token**) resolve; contas marcadas e números são mantidos.

### O sinal de conexão

No alto do menu fica sempre um sinal dizendo se o painel está conectado ao Facebook. Clicar nele abre Ajustes.

| Sinal | Quer dizer |
|---|---|
| Verde, "Conectado ao Facebook" | A última busca no Meta deu certo. Mostra quem conectou, quantas contas e há quanto tempo foi conferido. |
| Amarelo, "Conectado ao Facebook" | Está conectado, mas pede atenção: acesso vence em até 7 dias, nenhuma conta marcada ou alguma conta não atualizou. |
| Vermelho, "Facebook desconectado" / "Acesso vencido" | O Meta recusou o acesso ou ele venceu. Os números param de atualizar até reconectar. |
| Anel cinza, "Facebook não conectado" | Nenhuma conexão com o Meta (os dados de exemplo não contam). |
| Anel cinza, "Painel sem resposta" | O navegador não alcançou o próprio painel (programa fechado ou servidor fora do ar). |

O verde vem do que o Meta respondeu na última busca (a cada `SYNC_MINUTES`, ou em "Atualizar agora"), não de o token só
estar guardado. A tela confere o sinal sozinha a cada minuto.

### Limite de consultas do Meta

O Meta limita quantas consultas um aplicativo faz por hora em cada conta de anúncio, e quem insiste depois de barrado
fica barrado por mais tempo. O painel foi feito para nunca insistir:

- **"Atualizar agora" pode ser clicado à vontade.** Uma conta atualizada há menos de 10 minutos não é consultada de
  novo: o painel só avisa que já está em dia e a que horas libera a próxima busca. Os números do Meta não mudam mais
  rápido que isso.
- **O painel lê o medidor de uso que o Meta manda em cada resposta.** Quando uma conta passa de 75% do limite, ela
  descansa pelo tempo que o Meta indicar (5 minutos no mínimo) e as outras seguem.
- **Se o Meta chegar a recusar por limite**, o painel para todas as consultas até o horário indicado e depois continua
  sozinho. No alto da tela aparece "Limite do Meta: volta a buscar às HH:MM".
- **A primeira carga (60 dias) entra do dia mais recente para o mais antigo** e continua de onde parou, em vez de
  recomeçar do zero.

Em Ajustes, ao lado de "Contas do Meta", aparece o uso do limite na última consulta. Um aplicativo novo do Meta
começa no nível de acesso mais baixo, com limite pequeno: com muitas contas, a primeira carga pode levar algumas
rodadas. Isso é esperado e não bloqueia a conta de anúncio.

## O que o painel mostra

| Tela | Conteúdo |
|---|---|
| Números do período | Gasto, compras, custo por compra, receita, ROAS e cliques, com a variação contra o período anterior de mesmo tamanho. |
| Gráfico por dia | Uma medida por vez (gasto, compras, receita, custo por compra, ROAS). "Ver em tabela" mostra os mesmos números. |
| Menu lateral | Campanhas, Conjuntos, Anúncios, Páginas e Contas: cada item abre o painel agrupado daquele jeito. |
| Tabela | Clicar numa linha detalha (campanha › conjuntos › anúncios; página › anúncios). Busca, ordenação e CSV. |

**Páginas**: o painel lê o link de destino de cada anúncio no Meta e agrupa por domínio + caminho, sem parâmetros.
Assim dá para ver quanto cada página (ou cada versão de página, se cada versão tiver seu endereço) gastou e converteu.

### Limites que é bom saber

- **Compras e receita são as que o pixel do Meta informa**, não a venda real da plataforma de checkout. Cruzar com
  JVZoo/SendTrace é o próximo passo e ainda não existe.
- Os números usam a mesma regra de atribuição do Gerenciador de Anúncios. O Meta ajusta conversões com atraso, por isso
  cada atualização relê os últimos 8 dias.
- Os dias seguem o fuso de cada conta de anúncio; os valores, a moeda da conta. Com contas de moedas diferentes
  selecionadas, o painel avisa que o total mistura moedas: filtre por conta.
- "Anúncios ativos" vem da situação do anúncio no Meta no momento da última atualização.
- A versão da API do Meta fica em `META_API_VERSION` no `.env`. O Meta aposenta versões antigas: se as consultas
  começarem a falhar por versão, troque para a mais recente e reinicie.

## Publicar na VPS

Convive com o que já roda na mesma VPS: usa outra pasta (`/opt/painel-trafego`), outra porta (4330, só interna), outro
serviço (`painel-trafego`) e só **acrescenta** um bloco ao Caddyfile. O instalador não liga nem desliga o firewall e,
se as portas 80/443 forem de outro programa que não o Caddy do sistema, para antes de alterar qualquer coisa.

A pasta `..\painel-trafego-hostinger` tem o pacote pronto e um `LEIA-ME.txt` com o passo a passo completo.

Antes: criar no DNS um registro **A** do endereço do painel (ex.: `painel.seudominio.com`) apontando para o IP da VPS.

### Primeira vez

No PC, gerar o pacote (sem `.env`, `data`, `node_modules` e testes) e enviar:

```
python deploy/empacotar.py
scp "C:\Users\Administrator\Downloads\north\painel-trafego-hostinger\painel-trafego-deploy.zip" root@IP_DA_VPS:/root/
```

Na VPS, um comando por vez:

```
apt-get install -y unzip
unzip -o /root/painel-trafego-deploy.zip -d /opt
bash /opt/painel-trafego/deploy/check.sh painel.seudominio.com
bash /opt/painel-trafego/deploy/install.sh painel.seudominio.com
```

O `check.sh` só olha (sistema, quem atende as portas 80/443/4330, Caddy, Docker, firewall, DNS) e termina com um
RESULTADO dizendo se pode instalar. Só rode o `install.sh` se ele disser que pode.

O instalador mostra a **senha de entrada uma única vez** no fim. Anote e troque em Ajustes.

Se outro programa cuidar do HTTPS na VPS, `install.sh <dominio> --sem-proxy` instala o painel e o serviço sem tocar no
Caddy; falta então apontar o endereço para `127.0.0.1:4330` nesse outro programa.

### Atualizar

Gerar o pacote de novo, enviar com o mesmo `scp` e, na VPS:

```
unzip -o /root/painel-trafego-deploy.zip -d /opt
bash /opt/painel-trafego/deploy/update.sh
```

O `update.sh` faz backup do banco antes de reiniciar.

### Manutenção na VPS

| Para | Comando |
|---|---|
| Ver se está no ar | `systemctl status painel-trafego --no-pager` |
| Ver o log | `journalctl -u painel-trafego -n 50 --no-pager` |
| Esqueci a senha | `cd /opt/painel-trafego && sudo -u painel npm run senha -- --gerar` |
| Buscar no Meta agora | `cd /opt/painel-trafego && sudo -u painel npm run sync` |
| Backup manual | `/usr/local/bin/painel-trafego-backup` |

Backup automático: todo dia às 03h25, em `/var/backups/painel-trafego`, guardando 14 dias. As cópias ficam na própria VPS.
A chave que abre os tokens (`SECRET_KEY`) fica só no `.env`: se o `.env` se perder, basta colar os tokens de novo.

## Estrutura

```
src/config.ts    leitura do .env
src/db.ts        abre o banco e aplica mudanças (MIGRATIONS)
src/schema.sql   tabelas
src/crypto.ts    senha, sessão e cifra dos tokens
src/meta.ts      consultas à Marketing API do Meta (só leitura)
src/sync.ts      busca os números das contas marcadas e grava no banco
src/demo.ts      dados de exemplo
src/service.ts   login, conexões, contas e o relatório
src/app.ts       rotas
src/server.ts    sobe o servidor e agenda as atualizações
src/cli.ts       comandos "senha" e "sync"
web/             tela (HTML, CSS e JavaScript sem bibliotecas)
deploy/          instalação, atualização, backup, serviço e bloco do Caddy
test/            testes (npm test)
```

Mudança de banco: altere o `schema.sql` e acrescente um item no fim de `MIGRATIONS` em `src/db.ts`.
