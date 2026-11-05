/* Exposes the patch's scenarios only in the prototype scenario controls. */
const completionAction=action;
action=function(a){
 if(a==='scenario:Scostamento operativo'){if(acceptedRequest.status==='COMPLETED'){toast('Questa richiesta è già conclusa. Avvia una nuova simulazione per esplorare altri esiti.');return}recordDemoUsage(acceptedRequest.startingAvailable+25);acceptedRequest.status='EXECUTING';state.searchState='Ricerca in corso';render();toast('La richiesta prosegue.');return}
 if(a==='scenario:Errore tecnico'){if(acceptedRequest.status==='COMPLETED')return;acceptedRequest.status='EXCEPTION';state.searchState='Stiamo risolvendo un problema';render();return}
 if(a==='resume-demo'){acceptedRequest.status='EXECUTING';state.searchState='Ricerca in corso';render();toast('Ripresa simulata: criteri e impegni esterni conservati.');return}
 if(a==='end-empty'){finishDemoRequest('Nessuna disponibilità');currentShown=false;close();go('ricerca');return}
 if(a==='finish-stop-demo'){finishDemoRequest('Rinuncia dell’utente');currentShown=false;go('ricerca');return}
 if(a==='confirm-request'){if(!acceptDemoRequest())return}
 if(a.startsWith('movement:')){const t=transactions[Number(a.split(':')[1])];if(t?.demoUsage){modal(`<h2>Addebito operativo demo</h2><div class="summary-line"><span>Crediti realmente addebitati</span><b>${t.demoUsage.charged}</b></div><p>Questo movimento riguarda solo il saldo dell’utente. Gli scostamenti sostenuti da Digital Mop non generano debiti.</p>${btn('Chiudi','close','primary wide')}`);return}}
 completionAction(a);
 if(a==='confirm-stop'){acceptedRequest.status='WAITING';render()}
 if(a==='wait')acceptedRequest.status='WAITING';
 if(a==='next')acceptedRequest.status='EXECUTING';
};
const completionResearch=routes.ricerca;
routes.ricerca=function(){if(acceptedRequest.status==='COMPLETED'){const f=requestData();return heading('RICHIESTA CONCLUSA',state.searchState,'La gestione della richiesta è terminata.',badge('Conclusa'))+`<div class="columns"><section><div class="card"><h3>Esito della ricerca</h3><p>${esc(state.searchState)}</p><p>${esc(f.type)} · ${dateLabel(f.day)} · ${interval(f.time)}<br>${esc(f.place)}</p><p class="smallprint">Esito dimostrativo. Nessuna prenotazione è stata effettuata.</p>${link('Torna allo storico','storico','primary')}</div></section><section>${consumptionPanel()}</section></div>`}let content=completionResearch();if(acceptedRequest.status==='EXCEPTION')content=content.replace('<div class="columns">',`<div class="decision"><h3>La richiesta resta in carico.</h3><p>C’è stato un intoppo. Ce ne occupiamo noi: la tua richiesta rimane attiva.</p>${btn('Simula ripresa','resume-demo','primary')}</div><div class="columns">`);if(state.searchState==='Interruzione in corso')content+=`<div class="card"><h3>Chiusura dei contatti pendenti</h3><p>La rinuncia diventa conclusiva dopo aver gestito gli impegni esterni.</p>${btn('Simula chiusura completata','finish-stop-demo','primary')}</div>`;return content};
render();
