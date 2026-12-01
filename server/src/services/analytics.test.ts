import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateAnalytics, isRubric, type AnalyticsPair } from './analytics.ts'
const rubric = (n:number) => JSON.stringify({correctness:n,instructionFollow:n,completeness:n,clarity:n,verifiability:n})
function pair(n:number, overrides:Partial<AnalyticsPair> = {}): AnalyticsPair {
  return {id:`pair-${1795615470000+n}-t`,task_id:'t',experiment_id:'e',prompt_variant:'A',prompt_text:'test',category:'logika',model_a_id:'a',model_b_id:'b',model_a_content:'A',model_b_content:'B',model_a_latency_ms:100,model_b_latency_ms:300,model_a_tokens_in:10,model_b_tokens_in:10,model_a_tokens_out:20,model_b_tokens_out:20,model_a_cost_usd:0.01,model_b_cost_usd:0.03,model_a_hallucinated:0,model_b_hallucinated:0,model_a_error:null,model_b_error:null,left_is_a:1,vote:'a_wins',rubric_a:rubric(5),rubric_b:rubric(3),judged_at:`2026-11-25T12:00:0${n}Z`,...overrides}
}
const approx = (a:number,b:number) => assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`)
test('pierwsza ocena i średnia arytmetyczna',()=>{const [a]=calculateAnalytics([pair(1),pair(2,{rubric_a:rubric(1)})]).leaderboard; approx(a.avg_score,3);assert.equal(a.score_count,2)})
test('zmiana głosu przelicza Elo',()=>{const [a,b]=calculateAnalytics([pair(1,{vote:'b_wins'})]).leaderboard;assert.equal(a.elo,1188);assert.equal(b.elo,1212);assert.equal(b.wins,1)})
test('usunięcie ostatniej pary usuwa statystyki',()=>{assert.equal(calculateAnalytics([]).leaderboard.length,0)})
test('obie złe liczone bez zmiany Elo',()=>{const [a,b]=calculateAnalytics([pair(1,{vote:'both_bad'})]).leaderboard;for(const m of [a,b]){assert.equal(m.both_bad,1);assert.equal(m.elo,1200)}})
test('remis',()=>{const [a,b]=calculateAnalytics([pair(1,{vote:'tie'})]).leaderboard;assert.equal(a.ties,1);assert.equal(b.ties,1)})
test('koszt modelu nie jest dzielony; koszt sędziego osobno',()=>{const x=calculateAnalytics([pair(1)],[{created_at:'2026-11-25',cost:0.02}]);approx(x.leaderboard[0].total_cost_usd,0.01);approx(x.leaderboard[1].total_cost_usd,0.03);approx(x.daily.reduce((s,d)=>s+d.cost,0),0.06)})
test('nieoceniona para liczy koszt i czas, ale nie ocenę',()=>{const [a]=calculateAnalytics([pair(1,{vote:null,rubric_a:null,rubric_b:null})]).leaderboard;assert.equal(a.score_count,0);assert.equal(a.wins,0);assert.equal(a.avg_latency_ms,100);approx(a.total_cost_usd,0.01)})
test('halucynacje wyłącznie z oznaczonych weryfikacji',()=>{const [a]=calculateAnalytics([pair(1,{model_a_hallucinated:1}),pair(2,{hallucination_checked:1,model_a_hallucinated:1}),pair(3,{hallucination_checked:1})]).leaderboard;assert.equal(a.hallucination_checked,2);approx(a.hallucination_rate,0.5)})
test('brak rubryki nie tworzy fikcyjnej oceny',()=>{const [a]=calculateAnalytics([pair(1,{rubric_a:'{}'})]).leaderboard;assert.equal(a.score_count,0);assert.equal(a.wins,1)})
test('walidacja rubryki',()=>{assert.equal(isRubric(JSON.parse(rubric(5))),true);assert.equal(isRubric(JSON.parse(rubric(6))),false);assert.equal(isRubric({correctness:5}),false)})
test('statystyki kategorii i wariantu',()=>{const x=calculateAnalytics([pair(1),pair(2,{rubric_a:rubric(1)})]);approx(x.categories[0].avg_score,3);approx(x.variants[0].avg_latency,200);assert.equal(x.categories[0].comparisons,2)})
test('identyczne modele bez sztucznej zmiany Elo',()=>{const [a]=calculateAnalytics([pair(1,{model_b_id:'a'})]).leaderboard;assert.equal(a.elo,1200);assert.equal(a.wins,0)})
