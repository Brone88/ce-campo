const transactions=[]; // Session-local demo ledger shared by chat and booking.
/* Browser-only financial scenarios. No backend metering or real ledger. */
const creditWallet={available:128,guarantee:20,borrowed:20};
let acceptedRequest={status:'EXECUTING',startingAvailable:136,actual:8,charged:8,absorbed:0};
let latestConclusion=null;
function admissionCheck(){if(!state.verified||!state.phone||!state.email)return {ok:false,reason:'identity'};if(state.newRequest&&acceptedRequest.status!=='COMPLETED')return {ok:false,reason:'active'};return {ok:true}}
function showAdmissionFailure(reason){if(reason==='identity'){state.verificationReturn='home';go('verifica');return}modal(reason==='active'?`<h2>La tua ricerca è già in corso.</h2><p>Continuiamo a gestirla fino a un esito. Nel mockup puoi seguire una nuova richiesta alla volta.</p><a class="btn primary wide" href="#ricerca" onclick="close()">Segui la ricerca</a>`:`<h2>Prima di una nuova ricerca, ricarica.</h2><p>Hai esaurito i crediti disponibili per una nuova ricerca.</p><p>Le richieste già accettate e la gestione delle prenotazioni proseguono.</p><a class="btn primary wide" href="#crediti" onclick="close()">Vai al portafoglio</a><p class="info-footnote">Come funziona ${infoTip('admission','Crediti per una nuova ricerca')}</p>`)}
function acceptDemoRequest(){const check=admissionCheck();if(!check.ok){showAdmissionFailure(check.reason);return false}acceptedRequest={status:'EXECUTING',startingAvailable:creditWallet.available,actual:0,charged:0,absorbed:0};state.consumed=0;latestConclusion=null;return true}
function recordDemoUsage(actual){state.consumed=0}
function finishDemoRequest(outcome){acceptedRequest.status='COMPLETED';state.searchState=outcome;latestConclusion={...acceptedRequest,outcome};state.newRequest=false}
function completionInfo(){return ''}
function consumptionPanel(){return ''}
