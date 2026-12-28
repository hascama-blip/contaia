// Tipos de dominio compartidos por la app ContaIA.

export type NivelRiesgo = "bajo" | "medio" | "alto" | "critico";

/** ¿Es persona natural? RUC 10 (con DNI) o RUC 15 (extranjero). A ambos se les
 *  aplican las MISMAS reglas: con/sin negocio, rentas 4ta/5ta e ITF. */
export function esPersonaNatural(ruc?: string | null): boolean {
  return /^(10|15)/.test(String(ruc || ""));
}

/** ¿El contribuyente está OBLIGADO a llevar/presentar SIRE? RUC 20 (empresa) →
 *  sí; persona natural (RUC 10/15) → solo si tiene negocio (rentas de 3ª cat.).
 *  Una persona natural SIN negocio no está obligada a SIRE. */
export function llevaSire(c: { ruc?: string; negocio?: "con" | "sin" | null }): boolean {
  if (esPersonaNatural(c?.ruc)) return c?.negocio !== "sin";
  return true;
}

export interface SunatInfo {
  ruc: string;
  razonSocial: string;
  /** Estado del contribuyente: ACTIVO, BAJA DE OFICIO, etc. */
  estado: string;
  /** Condición de domicilio: HABIDO, NO HABIDO, NO HALLADO. */
  condicion: string;
  tipoContribuyente: string;
  direccion: string;
  /** Fecha de inscripción en el RUC (tal como la entrega SUNAT). */
  fechaInscripcion?: string;
  /** Fecha de inicio de actividades. */
  fechaInicioActividades?: string;
  /** Regímenes / afectaciones tributarias declaradas. */
  tributos: string[];
  /** Indica si emite comprobantes electrónicos. */
  comprobanteElectronico: boolean;
  /** Representantes legales (nombre completo + documento). */
  representantes?: RepresentanteLegal[];
  /** Fuente de los datos: "oficial" (API SUNAT SOL), "externo" (apis.net.pe) o "simulado". */
  fuente: "oficial" | "externo" | "simulado";
  consultadoAt: string;
}

/** Representante legal de un contribuyente (de SUNAT vía decolecta). */
export interface RepresentanteLegal {
  /** Tipo de documento: "DNI", "C.E.", etc. */
  tipoDoc?: string;
  /** Número de documento (DNI / C.E.). */
  numeroDoc: string;
  /** Nombre completo (apellidos y nombres) tal como lo entrega SUNAT. */
  nombre: string;
  /** Cargo: "GERENTE GENERAL", "APODERADO", etc. */
  cargo?: string;
  /** Fecha desde la que ejerce el cargo. */
  desde?: string;
}

export interface ExtraccionDocumento {
  /** RUC detectado en el documento, si aplica. */
  ruc?: string;
  /** Montos numéricos detectados (S/). */
  montos: number[];
  /** Posibles deudas / saldos detectados. */
  deudas: number[];
  /** Fechas detectadas (texto). */
  fechas: string[];
  /** Palabras clave tributarias encontradas. */
  palabrasClave: string[];
}

export interface Documento {
  id: string;
  clienteId: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  /** Texto crudo extraído por OCR. */
  ocrText: string;
  /** Estado del procesamiento OCR. */
  ocrStatus: "pendiente" | "procesado" | "error";
  extraccion: ExtraccionDocumento;
}

export interface Hallazgo {
  tipo: "sunat" | "documento" | "consistencia";
  severidad: NivelRiesgo;
  titulo: string;
  detalle: string;
}

export interface Diagnostico {
  /** Puntaje 0-100, mayor = mejor salud tributaria. */
  score: number;
  nivelRiesgo: NivelRiesgo;
  hallazgos: Hallazgo[];
  recomendaciones: string[];
  generatedAt: string;
}

/** Usuario que inicia sesión. La contraseña se guarda solo como hash (scrypt). */
export interface Usuario {
  id: string;
  nombre: string;
  email: string;
  passHash: string;
  createdAt: string;
  /** Rol: "supremo" (dueño de la plataforma), "admin" (dueño de un estudio)
   *  u "operador" (sub-usuario limitado). */
  rol?: "supremo" | "admin" | "operador";
  /** Id del admin del estudio al que pertenece (vacío = es admin/dueño). */
  parentId?: string;
  /** Estado de acceso de un estudio (admin): pendiente de aprobación del
   *  supremo, aprobado o rechazado. undefined = cuenta antigua (aprobada). */
  estado?: "pendiente" | "aprobado" | "rechazado";
  /** Fecha en que el supremo decidió (aprobó/rechazó). */
  decididoAt?: string;
  /** Módulos de paga desbloqueados por el supremo (legacy, keys sueltas). */
  modulos?: string[];
  /** Plan asignado por el supremo. De aquí se derivan los módulos.
   *  undefined = "basico" (gratis). */
  plan?: "basico" | "regular" | "premium" | "equipo";
  /** Vencimiento del plan de paga (YYYY-MM-DD). Al vencer, la cuenta vuelve al
   *  plan Básico. undefined = sin vencimiento. */
  planVence?: string;
  /** Usuario RESTRINGIDO a los Utilitarios RTP: solo ve /rtputilitarios y sus 4
   *  herramientas; sin menús (Inicio/Dashboard/Clientes/Planes/Equipo/Supremo). */
  soloRtp?: boolean;
  /** Recuperación de contraseña por ENLACE (legacy): hash del token + expiración. */
  resetTokenHash?: string;
  resetTokenExp?: string;
  /** Verificación del correo al registrarse. undefined = cuenta anterior a la
   *  verificación (se considera verificada); false = aún no verificó. */
  emailVerificado?: boolean;
  /** Código de 6 dígitos vigente (verificación de correo o cambio de clave):
   *  solo se guarda su hash, con vencimiento, intentos y último envío. */
  codigoHash?: string;
  codigoExp?: string;
  codigoTipo?: "verificacion" | "reset" | "acceso";
  codigoIntentos?: number;
  codigoEnviadoAt?: string;
  /** Cupo del módulo gratis (legacy): 3 consultas por ventana de 7 días. */
  usosGratis?: { usados: number; desde: string };
  /** Cupos del MES (zona Lima, "YYYY-MM") del estudio: generaciones por
   *  "RUC:paso" y comprobantes descargados en la Descarga masiva. Al cambiar de
   *  mes se reinicia. `lotes` = tandas ya contadas (SIRE de varios periodos). */
  cupos?: { mes: string; usos: Record<string, number>; lotes?: Record<string, string>; comprobantes?: number };
  /** Versión de sesión: al cambiar/restablecer la contraseña sube y las
   *  sesiones abiertas en otros equipos dejan de valer. */
  sesionVersion?: number;
  /** MODO GRABACIÓN (supremo): hasta esta fecha ISO las listas solo muestran las
   *  empresas de simulación (oculta las reales para grabar videos). */
  modoGrabacionHasta?: string;
  /** El supremo le habilitó el MODO SIMULACIÓN (empresas demo + modo grabación). */
  permisoDemo?: boolean;
  /** Vigilancia del buzón "todo el año" (la marca el supremo; p. ej. ASENCO): la Clave SOL de sus empresas
   *  se guarda hasta el 31 de diciembre en vez de 30 días. El 1 de enero se borran y deben registrarlas de nuevo. */
  vigilanciaAnual?: boolean;
  /** Constancias de aceptación de la Política de seguridad y de la
   *  Declaración de responsabilidad (una por versión aceptada). */
  aceptaciones?: AceptacionLegal[];
  /** Compró con el precio de lanzamiento (−50 %): lo conserva al renovar. */
  precioLanzamiento?: boolean;
  /** Plan Empresas (a cotizar): límites pactados con el cliente. 0 = sin límite;
   *  undefined = el valor por defecto del plan. */
  limitesCotizados?: { generaciones?: number; comprobantes?: number };
  /** Alertas al celular/correo (Telegram vinculado, correo, cronograma). */
  alertas?: AlertasUsuario;
}

/** Pago de un plan por la pasarela. Al confirmarse (webhook o cargo directo)
 *  se activa el plan del estudio por 30 días. */
export interface Pago {
  id: string;
  /** Admin del estudio que paga (los operadores heredan su plan). */
  userId: string;
  userEmail: string;
  userNombre: string;
  plan: "regular" | "premium";
  /** Monto en céntimos (S/ 9.99 → 999) y moneda. */
  montoCentimos: number;
  moneda: "PEN";
  /** true = precio de lanzamiento (−50 %, primeras 100 personas). */
  lanzamiento: boolean;
  /** true = pagado con las claves de TEST de la pasarela (no es dinero real):
   *  activa el plan para probar, pero no cuenta para los cupos de lanzamiento. */
  prueba?: boolean;
  proveedor: "culqi" | "mercadopago" | "izipay";
  estado: "pendiente" | "pagado" | "rechazado";
  /** Id del cargo/pago en la pasarela (para conciliar). */
  referencia?: string;
  detalle?: string;
  creadoAt: string;
  pagadoAt?: string;
  /** Vigencia que otorgó este pago (YYYY-MM-DD). */
  vigenteHasta?: string;
}

/** Aviso informativo que publica el supremo (lo ven todas las cuentas en el Inicio). */
export interface Aviso {
  id: string;
  titulo: string;
  texto: string;
  at: string;
  /** Fecha hasta la que se muestra (YYYY-MM-DD); vacío = sin límite. */
  hasta?: string;
}

export interface PlaneamientoEntradas {
  regimen: "general" | "mype" | "especial" | "rus" | "ninguno";
  coeficiente?: number | null;
  saldoFavorIgv: number;
  percepciones: number;
  retenciones: number;
  saldoFavorRenta: number;
  at?: string;
}

export interface Cliente {
  id: string;
  /** Empresa de SIMULACIÓN (solo supremo, para demos/videos): datos ficticios,
   *  nunca consulta SUNAT. Ver lib/demo.ts. */
  demo?: boolean;
  /** Dueño (usuario) de esta empresa: cada usuario ve solo lo suyo. */
  ownerId?: string;
  razonSocial: string;
  ruc: string;
  /** Persona natural (RUC 10/15): "con" negocio (obligado a SIRE) o "sin"
   *  negocio (NO obligado a SIRE). Para RUC 20 no aplica (siempre lleva SIRE). */
  negocio?: "con" | "sin";
  /** Último reporte de ITF consultado (persona natural), para el informe. */
  itf?: { ejercicio: string; filas: { periodo: string; concepto: string; monto: number }[]; total: number; consultadoEn: string } | null;
  email: string;
  telefono: string;
  createdAt: string;
  sunat: SunatInfo | null;
  documentos: Documento[];
  diagnostico: Diagnostico | null;
  /** Resúmenes SIRE (compras/ventas) por periodo. Las credenciales NO se guardan. */
  sire: SireResumen[];
  /** Buzón electrónico (urgentes) del mes en curso. */
  buzon: BuzonResumen | null;
  /** Estado de presentación SIRE guardado (presentado/no presentado por periodo). */
  sireEstado?: { estados: { periodo: string; presentadoVentas: boolean | null; presentadoCompras: boolean | null }[]; noObligado?: boolean; at: string } | null;
  /** Caché del DETALLE SIRE (propuesta) por clave `${tipo}-${periodo}` (ventas/compras),
   *  para no reconsultar SUNAT y reducir el 429. */
  sireDetalle?: Record<string, {
    columnas: string[]; filas: string[][]; comprobantes: number; at: string;
    /** Las filas están en `DATA_DIR/sire-detalle/<empresa>/<clave>.json` (store.json guarda solo esta ficha y `nFilas`).
     *  `filas` se lee del archivo al usarla y NO viaja al copiar o enviar el bloque: pedirla con `bloque.filas`. */
    enArchivo?: boolean; nFilas?: number;
    /** Comprobantes que SUNAT informó en el ticket de la propuesta (si lo informó). */
    informados?: number;
    /** Comprobantes que SUNAT dejó FUERA de la propuesta (ventas: "no incluidos", p. ej. rechazados;
     *  compras: "excluidos"). Van aparte: no cuentan en conciliaciones ni proyecciones. */
    noIncluidos?: { columnas: string[]; filas: string[][]; comprobantes: number; at: string; nota?: string; /** versión de la consulta que lo obtuvo */ v?: number; nFilas?: number };
  }>;
  /** Caché de PDFs descargados del buzón, por codMensaje (para no re-bajarlos). */
  buzonAdjuntos?: Record<string, AdjuntoCache>;
  /** Declaraciones mensuales (PDF) para comparar contra el SIRE. */
  declaraciones: DeclaracionMensual[];
  /** Declaraciones juradas ANUALES (Formulario 710) para comparar año vs año. */
  declaracionesAnuales: DeclaracionAnual[];
  /** Deudas tributarias (de fotos con OCR o ingresadas a mano). */
  deudas: Deuda[];
  /** Planeamiento tributario: datos MANUALES por periodo YYYYMM (saldo a favor del
   *  mes anterior, percepciones, retenciones, régimen, coeficiente). Ver lib/planeamiento.ts. */
  planeamiento?: Record<string, PlaneamientoEntradas>;
  /** Deudas del F36 (fraccionamiento Art. 36) extraídas del portal SOL. */
  deudasF36?: {
    tablas: DeudaF36Tabla[];
    /** Fecha de la última extracción (las 5 pestañas). */
    at?: string;
    generadoAt?: string;
    nota?: string;
    /** Trazabilidad del pedido de deuda (proceso asíncrono de SUNAT). */
    numPedido?: string;
    fechaPedido?: string;
    estado?: "sin-pedido" | "en-proceso" | "listo" | "extraido" | "vencido";
    estadoTexto?: string;
    accion?: string;
    verificadoAt?: string;
  } | null;
  /** Credenciales de la API SIRE guardadas (la Clave SOL NO se guarda). */
  credSire?: CredencialesSire | null;
  /** Seguimientos de mensajes del buzón (plazo de atención + comentario). */
  seguimientosBuzon?: SeguimientoBuzon[];
  /** Vigilancia automática del buzón (opt-in, Premium/Equipo): la Clave SOL se
   *  guarda CIFRADA, con vencimiento a 30 días y se borra al desactivar. */
  vigilancia?: VigilanciaBuzon | null;
  /** Aviso del vencimiento de la declaración mensual por Telegram/correo: SOLO si se marca
   *  esta empresa en Alertas (por defecto no se avisa). */
  avisoVencimiento?: boolean;
  /** Planilla de la empresa (utilitario "Planilla · AFP / ONP"): trabajadores, tasas corregidas
   *  por devengue y si se avisa el vencimiento de AFPnet. Ver lib/planilla.ts. */
  planilla?: import("./planilla").PlanillaEmpresa;
  /** Kallpa Green Manager: empresa gestionada por los agentes, saldo de detracciones por periodo
   *  y bandeja de documentos recibidos. Ver lib/kallpa.ts. */
  kallpa?: import("./kallpa").KallpaEmpresa;
}

/** Vigilancia nocturna del buzón de una empresa (consentimiento explícito). */
export interface VigilanciaBuzon {
  activo: boolean;
  solUser: string;
  /** Clave SOL cifrada (AES-256-GCM, llave del servidor). Nunca en claro. */
  claveEnc: string;
  guardadaAt: string;
  /** Vence a los 30 días: hay que volver a escribir la clave. */
  venceAt: string;
  /** Quién aceptó la vigilancia (id de usuario). */
  aceptadoPor: string;
  /** Ids de mensajes ya avisados (no se repiten). */
  vistos: string[];
  ultimoChequeo?: string;
  ultimoError?: string;
  erroresSeguidos?: number;
  /** Última vez que se avisó algo de esta empresa. */
  ultimaAlerta?: string;
  /** Ya se hizo la primera lectura del buzón: desde ahí solo se avisa lo que llegue después. */
  base?: boolean;
}

/** Preferencias de alertas de un usuario (canal Telegram y correo). */
export interface AlertasUsuario {
  /** chat_id de Telegram vinculado (vacío = no vinculado). */
  telegramChatId?: string;
  telegramNombre?: string;
  /** Código temporal para vincular Telegram (/start CODIGO). */
  telegramCodigo?: string;
  telegramCodigoAt?: string;
  /** Recibir también por correo (por defecto sí). */
  email?: boolean;
  /** Avisos del cronograma de DDJJ mensual (por defecto sí). */
  cronograma?: boolean;
  /** Cuándo usó su única alerta de prueba (cada envío consume Telegram/correo). */
  pruebaEnviadaAt?: string;
}

/** Credenciales SIRE persistidas (sin la Clave SOL, que es efímera). */
export interface CredencialesSire {
  solUser: string;
  clientId: string;
  clientSecret: string;
  guardadoAt: string;
}

/** Cuenta contable aprendida/sugerida para un proveedor (memoria del estudio). */
export interface ProveedorCuenta {
  ruc: string;
  razonSocial?: string;
  /** Rubro / actividad económica (de decolecta). */
  rubro?: string;
  cuenta: string;
  nombreCuenta?: string;
  /** "aprendido" = confirmado por el operario; "sugerido" = automático. */
  fuente: "aprendido" | "sugerido";
  actualizadoAt: string;
}

/** Deuda tributaria detectada/indicada (foto con OCR o ingreso manual). */
export interface Deuda {
  id: string;
  /** Tipo / concepto: "Renta - Regulariz. Pers. Jur.", "Multa", etc. */
  tipo: string;
  /** Sección del F36: Valores, Autoliquidadas, Otras deudas, No acogibles. */
  seccion?: string;
  /** Código de tributo (p. ej. 3081, 3121). */
  codigoTributo?: string;
  /** N° de valor / orden / documento. */
  numero?: string;
  descripcion: string;
  monto: number;
  /** Periodo libre, p. ej. "03/2024" o "2023". */
  periodo?: string;
  /** Entidad acreedora (SUNAT, EsSalud…). */
  entidad?: string;
  fuente: "ocr" | "manual";
  /** Texto crudo del OCR (para referencia). */
  ocrTexto?: string;
  creadoAt: string;
}

/**
 * Declaración Jurada ANUAL (Formulario 710 Renta Anual 3ra categoría) leída de
 * un PDF. Guarda los montos por casilla del Balance (Estados Financieros) y del
 * Estado de Resultados para comparar un ejercicio contra otro.
 */
export interface DeclaracionAnual {
  id: string;
  /** Ejercicio fiscal "YYYY" detectado del PDF. */
  ejercicio: string;
  ruc?: string;
  razonSocial?: string;
  formulario?: string;
  /** Monto por casilla detectada (código de 3 dígitos → monto). */
  valores: Record<string, number>;
  fuente: "pdf" | "manual";
  archivoNombre?: string;
  cargadoAt: string;
}

/** Una casilla (código → monto) detectada en la declaración. */
export interface CasillaDeclaracion {
  codigo: string;
  etiqueta?: string;
  monto: number;
}

/** Un concepto de compras del 621 (cada destino), con su base e IGV. */
export interface ConceptoCompra {
  codigo: string;
  etiqueta: string;
  base: number;
  igv: number;
}

/**
 * Declaración mensual (Formulario Virtual 621 IGV-Renta u otra) leída de un
 * PDF con capa de texto (sin OCR) o ingresada manualmente. Sirve para comparar
 * lo DECLARADO contra lo registrado en el SIRE del mismo periodo.
 */
export interface DeclaracionMensual {
  id: string;
  /** Periodo tributario "YYYYMM". */
  periodo: string;
  ruc?: string;
  /** Nº de formulario detectado (p.ej. "621"). */
  formulario?: string;
  /** Montos declarados (editables/confirmados por el contador). */
  ventasBase: number;
  ventasIgv: number;
  /** Desglose de ventas por concepto (no neteado): cada tipo con su monto. */
  ventasDetalle?: ConceptoCompra[];
  comprasBase: number;
  comprasIgv: number;
  /** Desglose de compras por concepto (no neteado): cada destino con su monto. */
  comprasDetalle?: ConceptoCompra[];
  /** Todas las casillas detectadas en el PDF (para calibrar/auditar). */
  casillas: CasillaDeclaracion[];
  /** "pdf" = leída de un archivo; "manual" = ingresada a mano. */
  fuente: "pdf" | "manual";
  archivoNombre?: string;
  cargadoAt: string;
  /** Marca este periodo como NO presentado (sale así en el informe). */
  noPresento?: boolean;
}

/** Una fila del comparativo declaración vs SIRE. */
export interface ComparativoFila {
  concepto: string;
  declarado: number;
  sire: number;
  /** declarado − sire. */
  diferencia: number;
  /** Diferencia relativa al SIRE, en % (0 si no hay base). */
  porcentaje: number;
  estado: "ok" | "alerta" | "sin-sire";
}

/** Comparativo de un periodo: declaración vs SIRE. */
export interface ComparativoPeriodo {
  periodo: string;
  filas: ComparativoFila[];
  hayDiferencias: boolean;
}

/** Totales de un bloque del SIRE (ventas o compras) en un periodo. */
export interface SireBloque {
  comprobantes: number;
  baseImponible: number;
  igv: number;
  inafectoExonerado: number;
  importeTotal: number;
}

/** Mensaje del buzón electrónico SUNAT. */
export interface BuzonMensaje {
  id: string;
  fecha: string;
  asunto: string;
  tipo: string;
  /** "peligroso" (fiscalización/no contenciosas), "urgente" (cobranza/valores), "otro". */
  nivel: "peligroso" | "urgente" | "otro";
  urgente: boolean;
  leido: boolean;
  /** Módulo del buzón: "notificaciones" (tipoMsj=2) o "mensajes" (tipoMsj=1). */
  origen?: "notificaciones" | "mensajes";
  /** Cantidad de archivos adjuntos (cantidadArchAdj). 0 = solo texto. */
  adjuntos?: number;
}

export interface BuzonResultado {
  mensajes: BuzonMensaje[];
  /** Fiscalización y no contenciosas (lo más peligroso). */
  peligrosos: BuzonMensaje[];
  /** Cobranza y valores. */
  urgentes: BuzonMensaje[];
  diag?: { pasos: any[] };
  /** SUNAT rechazó el login (clave/usuario incorrecto): NO se debe consumir uso. */
  loginError?: boolean;
  error?: string;
}

/** Una pestaña de deudas del F36 (Valores, Otras Deudas, etc.). */
export interface DeudaF36Tabla {
  pestana: string;
  headers: string[];
  filas: string[][];
}

/** PDF del buzón ya descargado y guardado (caché). */
export interface AdjuntoCache {
  /** Nombre del archivo guardado en uploads. */
  archivo: string;
  /** Nombre para descargar (sugerido por SUNAT). */
  nombre: string;
  /** Fecha en que se trajo el PDF de SUNAT por primera vez. */
  at: string;
  size: number;
  /** Última vez que ALGUIEN descargó/abrió este PDF (incluye desde caché). */
  descargadaAt?: string;
  /** Quién hizo la última descarga (para el estudio principal). */
  descargadoPorId?: string;
  descargadoPorNombre?: string;
}

/** Entrada de la bitácora de auditoría: quién hizo qué, cuándo y dónde.
 *  La ve el usuario líder (admin) del estudio. */
/** Constancia de que un usuario aceptó las políticas (evidencia). */
export interface AceptacionLegal {
  version: string;
  fecha: string;
  ip: string;
  userAgent: string;
  /** Documentos aceptados ("seguridad", "responsabilidad"). */
  documentos: string[];
  /** SHA-256 del texto exacto que se mostró y aceptó. */
  huella: string;
  /** Dónde aceptó: al registrarse o en un ingreso posterior. */
  origen: "registro" | "ingreso";
}

export interface AccionAuditoria {
  id: string;
  /** Fecha/hora de la acción (ISO). */
  at: string;
  /** Estudio (admin dueño) al que pertenece la acción. */
  studioId: string;
  usuarioId: string;
  usuarioNombre: string;
  rol?: "admin" | "operador";
  /** Sección donde ocurrió (Buzón, Fraccionamiento, Cliente, Credenciales…). */
  area: string;
  /** Qué hizo (verbo + objeto), legible. */
  accion: string;
  /** Empresa afectada (si aplica). */
  clienteId?: string;
  clienteNombre?: string;
  /** Texto libre opcional con más contexto. */
  detalle?: string;
}

/** Seguimiento de un mensaje del buzón: plazo de atención + comentario. */
export interface SeguimientoBuzon {
  codMensaje: string;
  asunto: string;
  /** Fecha del mensaje (para mostrar en el recordatorio). */
  fecha: string;
  origen?: "notificaciones" | "mensajes";
  /** Plazo de atención en días (5, 10 o 15). */
  diasAtencion: number;
  comentario: string;
  creadoAt: string;
  /** creadoAt + diasAtencion (cuando vence, se recuerda). */
  fechaLimite: string;
  /** Si ya se atendió (quita el recordatorio). */
  atendido?: boolean;
  /** Quién lo puso (para que el admin identifique al autor). */
  creadoPorId?: string;
  creadoPorNombre?: string;
}

/** Buzón persistido en el cliente (para el informe). */
export interface BuzonResumen {
  peligrosos: BuzonMensaje[];
  urgentes: BuzonMensaje[];
  /** Todas las notificaciones del periodo consultado (para el reporte PDF). */
  mensajes?: BuzonMensaje[];
  totalMensajes: number;
  consultadoAt: string;
}

/** Resumen mensual SIRE: cuánto compró y vendió en el periodo. */
export interface SireResumen {
  /** Periodo tributario "YYYYMM". */
  periodo: string;
  ventas: SireBloque;
  compras: SireBloque;
  /** Si el registro del periodo fue presentado/generado en SUNAT. */
  presentadoVentas: boolean;
  presentadoCompras: boolean;
  /** Contribuyente NO obligado a llevar SIRE (los montos "no aplican"). */
  noObligado?: boolean;
  /** Origen: "oficial" (API SIRE de SUNAT) o "simulado". */
  fuente: "oficial" | "simulado";
  consultadoAt: string;
}

// ============================================================
//  RTT — Reporte Tributario para Terceros (trazabilidad + webhook)
// ============================================================
// Máquina de estados de la generación del RTT de SUNAT. El bot dispara la
// generación en SOL (paso 3); SUNAT envía el PDF/XML por correo (asíncrono);
// un webhook de correo entrante lo captura (paso 5) y lo cruza por RUC.
export type EstadoRTT =
  | "creado"      // el usuario solicitó, aún no se dispara el bot
  | "pendiente"   // encolado, listo para el bot
  | "en_proceso"  // el bot ya envió la solicitud en SOL; esperando a SUNAT
  | "recibido"    // el webhook capturó el correo con el PDF/XML
  | "listo"       // archivo guardado y asociado al RUC; descargable
  | "error";      // falló el login, SUNAT no respondió, o timeout

export interface SolicitudRTT {
  id: string;
  ruc: string;
  razonSocial?: string;
  /** Correo de destino con sub-address del RUC: reportes+RUC{ruc}@dominio */
  emailDestino: string;
  estado: EstadoRTT;
  /** Historial de transiciones (para auditar y detectar atascos). */
  historial: { estado: EstadoRTT; at: string; nota?: string }[];
  creadoEn: string;
  actualizadoEn: string;
  rutaPdf?: string;   // nombre de archivo en UPLOADS_DIR/rtt
  rutaXml?: string;
  error?: string;
  solicitadoPor?: string; // userId
}

/** Solicitud del Reporte de Rentas y Retenciones (4ta/5ta) de una persona
 *  natural. Igual flujo que el RTT (correo → nube → webhook) pero el PDF se
 *  PARSEA (reporteRentas.ts) y se guarda el detalle. */
export interface SolicitudRentas {
  id: string;
  clienteId: string;
  ruc: string;
  emailDestino: string; // reportes+RENTAS{ruc}@dominio
  estado: "en_proceso" | "listo" | "error";
  /** Detalle parseado del reporte (por empleador, periodo, 4ta/5ta, totales). */
  reporte?: any;
  rutaPdf?: string;     // PDF en UPLOADS_DIR/rentas
  error?: string;
  creadoEn: string;
  actualizadoEn: string;
  solicitadoPor?: string;
}
