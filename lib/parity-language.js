// Translate explicit UI labels only. No DOM scanning or substitution inside data.
export function language(doc){
    try{return JSON.parse(doc.defaultView.localStorage.getItem('pdex_display_v1'))?.language==='es'?'es':'en';}
    catch{return 'en';}
}
const es={
    'Review transaction':'Revisar transacción','Signer and fee payer':'Firmante y responsable de la comisión',
    'Execution account':'Cuenta de ejecución','Origin':'Origen','Estimated network fee':'Comisión de red estimada',
    'Estimated fee with tip':'Comisión estimada con propina','Tip':'Propina','Pay fees in':'Pagar comisiones en',
    'Estimated debit':'Débito estimado','Next nonce':'Próximo nonce','Era':'Período','Valid before block':'Válida antes del bloque',
    'Genesis hash':'Hash del bloque génesis','Runtime spec':'Versión del entorno de ejecución',
    'Transaction version':'Versión de la transacción','Metadata fingerprint':'Huella de los metadatos',
    'Signing metadata hash':'Hash de metadatos para la firma','Decoded nested call':'Llamada anidada decodificada',
    'Reviewed call bytes':'Bytes de la llamada revisada','Submitted wrapper bytes':'Bytes del envoltorio que se enviará',
    'I reviewed the accounts, call, fee and deposit requirements.':'Revisé las cuentas, la llamada, la comisión y los depósitos requeridos.',
    'Approve and open wallet':'Aprobar y abrir la billetera','Cancel':'Cancelar','Prepare offline request':'Preparar solicitud sin conexión',
    'Compose a call':'Crear una llamada','Amounts use raw units. Encoding sends nothing.':'Usa unidades mínimas. La codificación no envía nada.',
    'Add item':'Añadir elemento','Item':'Elemento','Remove item':'Eliminar elemento',
    'Move up':'Subir','Move down':'Bajar','Move item {n} up':'Subir elemento {n}','Move item {n} down':'Bajar elemento {n}',
    'Import a call':'Importar llamada','Call hex or exported call JSON':'Llamada en hexadecimal o JSON exportado',
    'Insert call':'Insertar llamada','Remove a call before adding another.':'Elimina una llamada antes de añadir otra.',
    'Call':'Llamada','Encode call':'Codificar llamada','Load current runtime':'Cargar versión actual',
    'Copy call data':'Copiar datos','Encoded call (hex)':'Llamada codificada (hex)','Call documentation':'Documentación de la llamada',
    'Choose…':'Elegir…','Account':'Cuenta','Account status':'Estado de la cuenta','Account to recover':'Cuenta por recuperar',
    'Action':'Acción','Allowance':'Límite autorizado','Amount':'Cantidad','Approvals':'Aprobaciones','Asset accounts':'Cuentas del activo',
    'At execution':'Al ejecutar','Authority deposit':'Depósito de la autoridad','Authority':'Autoridad',
    'Balance after':'Saldo posterior','Balance':'Saldo','Beneficiary payout':'Pago al beneficiario','Beneficiary':'Beneficiario',
    'Body':'Órgano','Call hash':'Hash de la llamada','Call length':'Longitud de la llamada','Child value':'Valor de la subtarea',
    'Created at':'Creación','Creation index':'Índice de creación','Curator fee':'Comisión del curador','Curator':'Curador',
    'Current metadata':'Metadatos actuales','Decimals':'Decimales','Delay':'Demora','Delegate':'Delegado',
    'Deposit paid to recovered account on close':'Depósito para la cuenta recuperada al cerrar',
    'Deposit paid to':'Depósito pagado a','Deposit returned to owner':'Depósito devuelto al titular',
    'Deposit to new owner':'Depósito para el nuevo titular','Deposit to release':'Depósito por liberar',
    'Deposit to reserve':'Depósito por reservar','Deposit to slash':'Depósito por penalizar','Deposit':'Depósito',
    'Description':'Descripción','Dispatch origin':'Origen de ejecución','Display name':'Nombre visible',
    'Earliest claim':'Primer cobro posible','Eligible from block':'Disponible desde el bloque',
    'Estimated reserve after':'Reserva posterior estimada','Execution account reserve':'Reserva de la cuenta de ejecución',
    'Guardian approvals':'Aprobaciones de guardianes','Index':'Índice','Label':'Etiqueta','Metadata deposit':'Depósito de metadatos',
    'Minimum (raw units)':'Mínimo (unidades mínimas)','Minimum balance':'Saldo mínimo','Motion hold':'Retención por moción',
    'Multisig approval deposit':'Depósito por aprobación multifirma','Name':'Nombre','New account':'Cuenta nueva',
    'New deposit':'Nuevo depósito','New member key':'Clave del nuevo miembro','New metadata':'Metadatos nuevos',
    'New reserve':'Nueva reserva','Owner after':'Titular posterior','Owner now':'Titular actual','Owner':'Titular',
    'Parent / child':'Principal / secundaria','Parent balance':'Saldo principal','Parent':'Principal','Payment':'Pago',
    'Permanent':'Permanente','Proposal deposit':'Depósito de propuesta','Proposal':'Propuesta','Proposed call':'Llamada propuesta',
    'Proposer':'Proponente','Proxies':'Representantes','Proxy action':'Acción del representante','Proxy type':'Tipo de representación',
    'Recipient index':'Índice del destinatario','Recipient':'Destinatario','Record':'Registro','Recovery action':'Acción de recuperación',
    'Recovery':'Recuperación','Refund':'Reembolso','Registrar fee':'Comisión del registrador','Release to':'Liberar a favor de',
    'Remaining':'Restante','Removal from block':'Eliminación a partir del bloque','Remove delegate':'Eliminar delegado',
    'Remove up to':'Eliminar hasta','Remove':'Eliminar','Replaces pending transaction':'Reemplaza la transacción pendiente',
    'Required role':'Rol requerido','Rescuer':'Responsable de recuperación','Reserve to release':'Reserva por liberar',
    'Reserved after':'Reserva posterior','Reserved now':'Reserva actual','Return to parent':'Devolución a la cuenta principal',
    'Spawner and deposit recipient':'Creador y destinatario del depósito','Status after':'Estado posterior','Status':'Estado',
    'Sub-account':'Subcuenta','Suffix authority':'Autoridad del sufijo','Supply after':'Emisión posterior',
    'Supply at risk':'Emisión en riesgo','Symbol':'Símbolo','Target account':'Cuenta de destino',
    'Total transaction weight':'Peso total de la transacción',
    'Treasury':'Tesorería','Updated bond':'Garantía actualizada','Username':'Nombre de usuario','Weight':'Peso',
    'Delegate announcement reserve':'Reserva por anuncio del delegado','Current reserve':'Reserva actual',
    'Draft and sharing':'Borrador y enlace','Save draft':'Guardar borrador','Load draft':'Cargar borrador',
    'Forget draft':'Eliminar borrador','Copy call link':'Copiar enlace','Send as':'Enviar como',
    'Connected account':'Cuenta conectada','Recovered account':'Cuenta recuperada','Unsigned':'Sin firma',
    'Review unsigned call':'Revisar llamada sin firma','Review replacement':'Revisar reemplazo','Review retry':'Revisar reintento',
    'Review call':'Revisar llamada','Sign with':'Firmar con','Connected wallet':'Billetera conectada',
    'Offline file or QR':'Archivo sin conexión o QR','Hardware via extension':'Dispositivo mediante extensión',
    'Offline signer address':'Dirección del firmante sin conexión','Proxied account':'Cuenta representada',
    'Saved multisig':'Multifirma guardada','Start':'Iniciar','Approve pending':'Aprobar pendiente',
    'Account to act for':'Cuenta representada','Direct':'Directa','Multisig':'Multifirma'
};
export function label(locale,text){
    return locale==='es'&&Object.hasOwn(es,text)?es[text]:text;
}
export function localize(doc){
    const locale=language(doc);
    return text=>label(locale,text);
}
