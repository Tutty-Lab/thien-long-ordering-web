import {test} from 'node:test';
import assert from 'node:assert/strict';
import {allergensInput,menuInput,restaurantInput,categoryInput} from '../server/admin-contracts.js';
const item={id:'one',name:'Phở bò',category:'Món chính',description:'',image:'https://example.com/pho.jpg',price_cents:1300,sale_cents:1150,available:true};
test('menu contract protects price, image URL and availability types',()=>{assert.ok(menuInput.safeParse(item).success);for(const patch of [{price_cents:1.5},{price_cents:-1},{sale_cents:1400},{sale_cents:0},{image:'javascript:alert(1)'},{image:'http://example.com/a.jpg'},{available:'true'}])assert.equal(menuInput.safeParse({...item,...patch}).success,false);assert.ok(menuInput.safeParse({...item,sale_cents:null,image:''}).success)});
test('menu contract takes the photos the site ships with, also from subfolders',()=>{for(const image of ['/restaurant/bun-cha.jpg','/restaurant/landing/karte-wok.webp'])assert.ok(menuInput.safeParse({...item,image}).success,image);for(const image of ['/restaurant/../secret.png','/other/a.png','/restaurant/landing/','kein bild'])assert.equal(menuInput.safeParse({...item,image}).success,false,image)});
test('a dish keeps "nothing stated" apart from "nothing to declare"',()=>{
 const read=(patch:object)=>menuInput.safeParse({...item,...patch}).data;
 assert.equal(read({})!.allergens,undefined,'a page that does not know the field leaves the statement alone');
 assert.equal(read({allergens:null})!.allergens,null);
 assert.deepEqual(read({allergens:[]})!.allergens,[]);
 assert.deepEqual(read({allergens:['wheat','enhancer'],marks:['vegan']})!.marks,['vegan']);
 for(const patch of [{allergens:['gluten']},{allergens:'wheat'},{marks:['wheat']},{marks:null}])assert.equal(read(patch),undefined);
 assert.ok(allergensInput.safeParse({ids:['one'],allergens:null}).success);
 for(const body of [{ids:[],allergens:[]},{ids:['one']},{ids:['one'],allergens:['vegan']},{ids:['one'],allergens:[],tenant:'x'}])assert.equal(allergensInput.safeParse(body).success,false);
});
test('category and restaurant inputs enforce meaningful limits',()=>{assert.equal(categoryInput.safeParse({name:'   '}).success,false);assert.equal(categoryInput.safeParse({name:'a'.repeat(81)}).success,false);const data={name:'Thiên Long',address:'Olgastraße 5',phone:'',preparation_minutes:20};assert.ok(restaurantInput.safeParse(data).success);assert.equal(restaurantInput.safeParse({...data,preparation_minutes:0}).success,false);assert.equal(restaurantInput.safeParse({...data,preparation_minutes:181}).success,false)});
