// ------------------------------------
// CONFIGURACIÓN
// ------------------------------------
// URL pública del proxy en Railway (rama Proxy)
const EN_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const PROXY_URL = EN_LOCAL ? "http://localhost:3000" : "https://ventateoricaplasticauchos-production.up.railway.app";
const TIEMPO_MAXIMO_MS = 60000;
const CANTIDAD_MAXIMA = 999;
const TALLA_MINIMA = 15;
const TALLA_MAXIMA = 50;

// Errores que no dejan registrar ventas y qué se le muestra a la persona
const BLOQUEOS = {
    SIN_INGRESO: { icono: "pin", titulo: "Te falta el ingreso de hoy" },
    YA_SALIO: { icono: "salida", titulo: "Ya marcaste salida" },
    INGRESO_SIN_PDV: { icono: "pin", titulo: "Tu ingreso no tiene punto de venta" },
};

// ------------------------------------
// ESTADO
// ------------------------------------
let cedula = "";
let visita = null;
let productos = [];
let volver = null; // qué hace el botón Volver en la pantalla actual

const $ = (id) => document.getElementById(id);
const pantalla = $("pantalla");

// Íconos de línea, dibujados aquí para no depender de otra página
const TRAZOS = {
    pin: '<path d="M12 21s7-6.2 7-11.500a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    check: '<path d="M5 12.500l4.5 4.500L19 7.5"/>',
    lupa: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    sol: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.600L7 7M17 17l1.4 1.400M5.6 18.400L7 17M17 7l1.4-1.4"/>',
    luna: '<path d="M20 14.500A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.500z"/>',
    candado: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    caja: '<path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>',
    salida: '<path d="M14 4H6v16h8M10 12h10M17 8.500l3.5 3.5-3.5 3.5"/>',
    persona: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-4 3.4-6 7-6s6.4 2 7 6"/>',
    zapato: '<path d="M3 8v9h18v-2.500c0-1.8-1.3-2.7-3-3l-4.5-1L10 7C8 9 5.5 9 3 8zM3 14h18"/>',
};
const icono = (nombre) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${TRAZOS[nombre]}</svg>`;

// ------------------------------------
// UTILIDADES
// ------------------------------------
function esc(valor) {
    return String(valor ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const normalizar = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();

function mostrar(html, { atras = null, punto = Boolean(cedula) } = {}) {
    pantalla.innerHTML = html;
    pintarPunto(punto);
    $("aviso").hidden = true;
    volver = atras;
    $("btnVolver").hidden = !atras;
    $("btnSalir").hidden = !cedula;
    window.scrollTo(0, 0);
}

let temporizadorAviso;
function avisar(mensaje, tipo = "error") {
    const aviso = $("aviso");
    aviso.textContent = mensaje;
    aviso.className = `aviso ${tipo}`;
    aviso.hidden = false;
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(() => { aviso.hidden = true; }, tipo === "ok" ? 2000 : 6000);
}

// Muestra una ventana y devuelve el valor del botón tocado ("" si se cierra)
function preguntar(html, botones) {
    const dialogo = $("dialogo");
    dialogo.innerHTML = `<form method="dialog">${html}<div class="dialogo-botones">${botones.map((b) =>
        `<button class="btn ${b.clase || ""}" value="${esc(b.valor)}">${esc(b.texto)}</button>`).join("")}</div></form>`;
    dialogo.returnValue = "";
    dialogo.showModal();
    return new Promise((ok) => dialogo.addEventListener("close", () => ok(dialogo.returnValue), { once: true }));
}

async function conCarga(texto, fn) {
    $("cargandoTexto").textContent = texto;
    $("cargando").hidden = false;
    try { return await fn(); } finally { $("cargando").hidden = true; }
}

async function api(metodo, ruta, body) {
    let respuesta;
    let datos;
    try {
        respuesta = await fetch(`${PROXY_URL}/api${ruta}`, {
            method: metodo,
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout ? AbortSignal.timeout(TIEMPO_MAXIMO_MS) : undefined,
        });
        datos = await respuesta.json();
    } catch {
        throw Object.assign(new Error("No hay conexión. Revisa tu internet e intenta de nuevo."), { codigo: "SIN_CONEXION" });
    }
    if (!respuesta.ok) throw Object.assign(new Error(datos.error || "Ocurrió un error. Intenta de nuevo."), datos);
    return datos;
}

const pares = (n) => `${n} ${Number(n) === 1 ? "par" : "pares"}`;
const codigoEnvio = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

// ------------------------------------
// PUNTO DE VENTA (siempre visible)
// ------------------------------------
const lugar = () => [visita.direccion, visita.poblacion].filter(Boolean).map(esc).join(" · ");

// Ficha completa: se muestra en la pantalla de inicio
function fichaPunto(accion) {
    return `
        <section class="ficha">
            <p class="ficha-titulo">${icono("pin")} ${accion}</p>
            <div class="ficha-cuerpo">
                <strong>${esc(visita.pdv)}</strong>
                <dl>
                    ${visita.direccion ? `<div><dt>Dirección</dt><dd>${esc(visita.direccion)}</dd></div>` : ""}
                    <div><dt>Ciudad</dt><dd>${esc(visita.poblacion)}</dd></div>
                    <div><dt>SAP</dt><dd>${esc(visita.sap)}</dd></div>
                </dl>
            </div>
        </section>`;
}

// Franja debajo de la barra: aparece cuando la ficha no está a la vista
const vigia = new IntersectionObserver(([e]) => document.body.classList.toggle("con-punto", !e.isIntersecting), { rootMargin: "-52px 0px 0px" });
function pintarPunto(visible) {
    vigia.disconnect();
    const ficha = pantalla.querySelector(".ficha");
    const fija = Boolean(visible && visita && !ficha);
    document.body.classList.toggle("con-punto", fija);
    document.body.classList.toggle("punto-arriba", fija);
    if (!visible || !visita) return;
    $("punto").innerHTML = `<em>${icono("pin")}Estás en</em><span><strong>${esc(visita.pdv)}</strong><small>${lugar()}</small></span>`;
    if (ficha) vigia.observe(ficha);
}

// ------------------------------------
// 1. CÉDULA
// ------------------------------------
function pantallaCedula(valor = "") {
    cedula = "";
    visita = null;
    try { sessionStorage.removeItem("cedula"); } catch { /* sin almacenamiento */ }
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">${icono("persona")}</div>
            <h1>¡Hola!</h1>
            <p>Escribe tu cédula para registrar tus ventas</p>
            <form id="formCedula" novalidate>
                <input id="cedula" class="campo-grande" type="text" inputmode="numeric" autocomplete="off" maxlength="15"
                    placeholder="Número de cédula" aria-label="Número de cédula" value="${esc(valor)}">
                <button class="btn">Ingresar</button>
            </form>
        </section>`);
    $("cedula").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, ""); });
    $("formCedula").addEventListener("submit", (e) => {
        e.preventDefault();
        const numero = $("cedula").value;
        if (numero.length < 3) return avisar("Escribe tu número de cédula.");
        document.activeElement.blur();
        ingresar(numero);
    });
}

async function ingresar(numero) {
    try {
        const datos = await conCarga("Revisando tu ingreso de hoy…", () => api("GET", `/ingreso/${numero}`));
        cedula = numero;
        visita = datos.visita;
        productos = datos.productos;
        try { sessionStorage.setItem("cedula", numero); } catch { /* sin almacenamiento */ }
        pantallaProductos();
    } catch (err) {
        if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err, numero);
        if (!cedula) pantallaCedula(numero);
        avisar(err.message);
    }
}

function pantallaBloqueo(err, numero = cedula) {
    const bloqueo = BLOQUEOS[err.codigo];
    const nombre = err.nombre || visita?.nombre;
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono alerta">${icono(bloqueo.icono)}</div>
            <h1>${bloqueo.titulo}</h1>
            ${nombre ? `<p class="fuerte">${esc(nombre)}</p>` : ""}
            <p>${esc(err.message)}</p>
            <button class="btn" id="reintentar" type="button">Ya lo hice, revisar de nuevo</button>
            <button class="btn claro" id="otra" type="button">Usar otra cédula</button>
        </section>`, { punto: false });
    $("reintentar").onclick = () => ingresar(numero);
    $("otra").onclick = () => pantallaCedula();
}

// ------------------------------------
// 2. ELEGIR PRODUCTO
// ------------------------------------
function pantallaProductos() {
    mostrar(`
        <div class="saludo"><span>Bienvenido(a)</span><h1>${esc(visita.nombre)}</h1></div>
        ${fichaPunto("Estás registrando ventas en")}
        <h2>¿Qué producto vendiste?</h2>
        <div class="buscador">
            ${icono("lupa")}
            <input id="buscar" type="search" autocomplete="off" placeholder="Busca el producto" aria-label="Buscar producto">
        </div>
        <div id="lista"></div>`);
    const lista = $("lista");
    // Cada palabra debe estar en el nombre o el modelo
    const pintar = (consulta) => {
        const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
        const hallados = productos.filter((p) => palabras.every((x) => normalizar(`${p.producto} ${p.modelo}`).includes(x)));
        lista.innerHTML = hallados.length
            ? hallados.map((p) => `
                <button class="hallado" data-producto="${esc(p.producto)}" type="button">
                    <i class="miniatura">${icono("zapato")}</i>
                    <span><strong>${esc(p.producto)}</strong><small>Modelo ${esc(p.modelo)}</small></span><em>›</em>
                </button>`).join("")
            : `<p class="centro">No encontramos “${esc(consulta)}”. Prueba con menos palabras.</p>`;
    };
    pintar("");
    // Al buscar, el campo sube para dejar espacio a los resultados
    const subir = () => window.scrollTo(0, pantalla.querySelector(".ficha").getBoundingClientRect().bottom + window.scrollY - 44);
    $("buscar").onfocus = subir;
    $("buscar").oninput = (e) => { pintar(e.target.value.trim()); subir(); };
    lista.onclick = (e) => {
        const boton = e.target.closest("[data-producto]");
        if (boton) pantallaVenta(productos.find((p) => p.producto === boton.dataset.producto));
    };
}

// ------------------------------------
// 3. TALLA Y CANTIDAD
// ------------------------------------
function resumenVenta(producto, talla, cantidad) {
    return `
        <div class="resumen">
            <strong>${esc(producto)}</strong>
            <div><span>Talla<b>${esc(talla)}</b></span><span>Vendiste<b>${pares(cantidad)}</b></span></div>
        </div>
        <p class="donde">${icono("pin")}<span><strong>${esc(visita.pdv)}</strong><br>${lugar()}</span></p>`;
}

function pantallaVenta(producto) {
    let envio = codigoEnvio(); // se conserva al reintentar, para no duplicar la venta
    mostrar(`
        <div class="producto">
            <i class="miniatura">${icono("zapato")}</i>
            <span><small>Producto vendido</small><h1>${esc(producto.producto)}</h1></span>
        </div>
        <form id="formVenta" class="tarjeta" novalidate>
            <h2 class="paso"><b>1</b> Escribe la talla que vendiste</h2>
            <input id="talla" class="campo-talla" type="text" inputmode="numeric" autocomplete="off" maxlength="2" placeholder="Ej: 36" aria-label="Talla">
            <h2 class="paso"><b>2</b> ¿Cuántos pares vendiste?</h2>
            <div class="cantidad">
                <button type="button" id="menos" aria-label="Quitar uno">−</button>
                <input id="cantidad" type="text" inputmode="numeric" autocomplete="off" maxlength="3" placeholder="0" aria-label="Cantidad de pares">
                <button type="button" id="mas" aria-label="Agregar uno">+</button>
            </div>
            <button class="btn verde">Registrar venta</button>
        </form>`, { atras: pantallaProductos });

    const campo = $("cantidad");
    const campoTalla = $("talla");
    const cambiar = (n) => { campo.value = Math.min(CANTIDAD_MAXIMA, Math.max(1, Number(campo.value) + n)); envio = codigoEnvio(); };
    $("menos").onclick = () => cambiar(-1);
    $("mas").onclick = () => cambiar(1);
    $("formVenta").oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ""); envio = codigoEnvio(); };
    $("formVenta").onsubmit = async (e) => {
        e.preventDefault();
        const talla = Number(campoTalla.value);
        const cantidad = Number(campo.value);
        if (!talla) { campoTalla.focus(); return avisar("Escribe la talla que vendiste."); }
        if (talla < TALLA_MINIMA || talla > TALLA_MAXIMA) {
            campoTalla.focus();
            return avisar(`Revisa la talla: debe ser de ${TALLA_MINIMA} a ${TALLA_MAXIMA}.`);
        }
        if (!cantidad) { campo.focus(); return avisar("Escribe cuántos pares vendiste."); }
        document.activeElement.blur();
        const r = await preguntar(`<h2>¿Está bien esta venta?</h2>
            ${resumenVenta(producto.producto, talla, cantidad)}
            ${producto.tallas.some((t) => Number(t) === talla) ? "" : `<p class="ojo">La talla ${talla} no aparece en la lista de este producto. Revisa que esté bien escrita.</p>`}
            <p>Después de registrarla no se puede cambiar.</p>`,
        [{ texto: "Sí, registrar", valor: "si", clase: "verde" }, { texto: "No, corregir", valor: "", clase: "claro" }]);
        if (r !== "si") return;
        try {
            const venta = await conCarga("Guardando tu venta…", () => api("POST", `/venta/${cedula}`,
                { producto: producto.producto, talla, cantidad, envio }));
            pantallaGuardada(producto, venta);
        } catch (err) {
            if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err);
            avisar(err.codigo === "SIN_CONEXION"
                ? "No pudimos confirmar tu venta. Toca “Registrar venta” otra vez sin cambiar nada: no se va a duplicar."
                : err.message);
        }
    };
}

// ------------------------------------
// 4. VENTA GUARDADA
// ------------------------------------
function pantallaGuardada(producto, venta) {
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono ok">${icono("check")}</div>
            <h1>¡Venta registrada!</h1>
            ${resumenVenta(venta.producto, venta.talla, venta.cantidad)}
            <button class="btn" id="otroProducto" type="button">Registrar otro producto</button>
            <button class="btn claro" id="otraTalla" type="button">Otra talla de este mismo</button>
            <p>Si ya terminaste, puedes volver al bot.</p>
        </section>`, { atras: pantallaProductos });
    $("otroProducto").onclick = pantallaProductos;
    $("otraTalla").onclick = () => pantallaVenta(producto);
}

// ------------------------------------
// NAVEGACIÓN
// ------------------------------------
$("btnVolver").onclick = () => volver?.();
$("btnSalir").onclick = async () => {
    const r = await preguntar("<h2>¿Quieres salir?</h2><p>Las ventas que ya registraste quedan guardadas.</p>",
        [{ texto: "Sí, salir", valor: "si" }, { texto: "No", valor: "", clase: "claro" }]);
    if (r === "si") pantallaCedula();
};

// El botón "atrás" del celular hace lo mismo que Volver, en vez de cerrar la página
history.pushState(null, "");
window.addEventListener("popstate", () => {
    if (!cedula) return history.back();
    history.pushState(null, "");
    if ($("dialogo").open) return $("dialogo").close("");
    if ($("cargando").hidden) volver?.();
});
let guardada = "";
try { guardada = sessionStorage.getItem("cedula") || ""; } catch { /* sin almacenamiento */ }
pantallaCedula(guardada);
if (guardada) ingresar(guardada);
