// Nomes de tela das áreas e dos papéis que o /me devolve (códigos do banco). Sem React: o painel de Perfil e o menu da
// conta usam os mesmos rótulos.

export const NOME_AREA: Record<string, string> = {
  chefia: "Chefia",
  legislativo: "Legislativo",
  fiscalizacao: "Fiscalização",
  atendimento: "Mobilização",
  mobilizacao: "Mobilização (legada)",
  comunicacao: "Comunicação",
  articulacao: "Articulação Política",
  administrativo: "Administrativo",
};

export const NOME_PAPEL: Record<string, string> = {
  deputado: "Deputado",
  chefia: "Chefia",
  auditor: "Auditor",
  admin_identidade: "Admin de identidade",
};
