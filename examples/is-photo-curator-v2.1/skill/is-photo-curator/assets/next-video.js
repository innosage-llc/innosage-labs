(() => {
  const header = document.querySelector('body > header');
  const main = document.querySelector('#app');
  const base = location.pathname;

  const node = (tag, className, label) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (label !== undefined) element.textContent = label;
    return element;
  };
  const links = () => {
    const nav = node('nav', 'video-links');
    for (const [label, href, active] of [['照片', deskUrl(), false], ['视频 Beta', deskUrl(true), true], ['精选素材库',base+'?next=1&library=1',false]]) {
      const link = node('a', '', label);
      link.href = href;
      link.addEventListener('click', event => {
        if (saving) event.preventDefault();
      });
      if (active) link.setAttribute('aria-current', 'page');
      nav.append(link);
    }
    if (state?.mixed) {
      const link=node('a','','事件整理 Beta');
      link.href=base+'?next=1&events=1';
      nav.append(link);
    }
    return nav;
  };
  const stateRequest = () => fetch(base + 'video-state', {cache: 'no-store'}).then(response => {
    if (!response.ok) throw new Error('无法读取视频整理记录');
    return response.json();
  });

  let state;
  let filter = new URLSearchParams(location.search).get('view') || 'all';
  let saving = false;
  let message = '';
  let query = '';
  const playbackSegments = new WeakMap();
  let activePreview;
  let mutePreference = false;
  let captionsOn = true;

  let returnFromDialog;
  const dialog = node('dialog', 'video-dialog');
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  // Native close events run on a later frame. Return the timeline before
  // the next card can open, and ignore an older event after reopening.
  function releaseDialog() {
    if (dialog.open || !dialog.firstChild) return;
    const release = returnFromDialog;
    returnFromDialog = undefined;
    if (release) release();
    else dialog.querySelector('video')?.pause();
    dialog.replaceChildren();
  }
  dialog.addEventListener('close',releaseDialog);
  const title = (name, explanation) => main.append(node('h1', '', name), node('p', 'muted', explanation));
  const statusOf = item => item.preview_unavailable ? 'review' : item.selection || item.visual_review?.recommendation || item.recommendation || 'review';
  const explain = item => item.visual_review?.reason || item.reason;
  const time = seconds => {
    const elapsed = Math.max(0, Math.floor(seconds || 0));
    const components = [Math.floor(elapsed / 60), elapsed % 60];
    if (elapsed >= 3600) components.splice(0, 1, Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60);
    return components.map(value => String(value).padStart(2, '0')).join(':');
  };
  const detailedTime = seconds => {
    const ms = Math.round(seconds * 1000);
    return time(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0').replace(/0{1,2}$/, '');
  };
  const inBounds = (segment, duration) => Number.isFinite(segment?.at) && Number.isFinite(segment.end)
    && segment.at >= 0 && segment.at < segment.end && segment.end <= duration;
  const confirmedHighlight = item => {
    const segment = item.segments?.highlight;
    return segment?.source === 'visual' && inBounds(segment, item.analysis?.duration) ? segment : null;
  };
  const highlightKinds = new Map([
    ['expression', '表情'], ['interaction', '互动'], ['memory', '纪念'], ['scenery', '光影与风景'], ['action', '动作'],
  ]);
  const cueKinds = {speech:'对白', ambient:'环境声', screen:'录屏'};
  const discoveryKinds = {manual:'手动添加', visual:'画面', memory:'记忆', emotion:'情感', narrative:'叙事', ...cueKinds};
  const sourcesOf = pick => [...new Set([...(pick.sources || []), ...(Object.hasOwn(cueKinds, pick.kind) ? [pick.kind] : [])])]
    .map(key => discoveryKinds[key]).filter(Boolean);
  function pickSource(pick, voice, subtitle) {
    const sources = new Set([pick.kind, ...(pick.sources || [])]);
    const screen = sources.has('screen');
    const sound = sources.has('speech') || sources.has('ambient');
    const frames = pick.times || [];
    const visible = frames.length ? frames.some(t=>pick.at<=t && t<pick.end) :
      screen || sources.has('visual') || !sound;
    if (pick.manual || sources.has('manual')) return ['manual','手动'];
    if (voice || sound) {
      // A legacy visual pick can be moved onto a reviewed voice line.
      // Mark both only when evidence for both is still inside this cut.
      if (visible && (frames.length || screen || sources.has('visual')))
        return ['both',subtitle ? '画面＋字幕' : '画面＋原声'];
      return ['audio',subtitle ? '字幕' : '原声'];
    }
    if (!visible) return ['manual','手调'];
    return ['visual',screen ? '录屏' : '画面'];
  }
  const hasSubtitles = item => ['SRT', 'VTT'].includes(item.context?.speech?.engine);
  const isSubtitle = (item, cue) => cue.kind === 'speech' && hasSubtitles(item);
  const cueLabel = (item, cue) => isSubtitle(item, cue) ? '字幕' : cueKinds[cue.kind];
  const cuesOf = item => (item.context?.cues || []).filter(cue => Object.hasOwn(cueKinds, cue.kind)
    && inBounds(cue, item.analysis?.duration) && cue.text?.trim() && (cue.kind === 'screen' || isSubtitle(item, cue)
      || (item.analysis.has_audio && item.context.audio !== false)));
  const canAnalyze = item => state.status === 'review' && !state.round && !state.archive_active &&
    !!item.analysis && !!item.segment_plan?.key && !item.preview_unavailable;
  // Fold common Han variants for search only. Keep transcripts, quotes and SRT verbatim.
  /* Character pairs derived from Unicode ICU 76 Traditional-Simplified, one code point at a time.
Copyright: Copyright © 1991-2022 Unicode, Inc.
License: MIT
 Permission is hereby granted, free of charge, to any person
 obtaining a copy of this software and associated
 documentation files (the "Software"), to deal in the
 Software without restriction, including without limitation
 the rights to use, copy, modify, merge, publish, distribute,
 sublicense, and/or sell copies of the Software, and to
 permit persons to whom the Software is furnished to do so,
 subject to the following conditions:

 The above copyright notice and this permission notice shall
 be included in all copies or substantial portions of the
 Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
 KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
 PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS
 OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR
 OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
  */
  const variants = '丟丢並并乾干亂乱亙亘亞亚佇伫佈布佔占併并來来侖仑侶侣侷局俁俣係系俔伣俠侠俬私俱具倀伥倆俩倈俫倉仓個个們们倖幸倣仿倫伦偉伟側侧偵侦偽伪傑杰傖伧傘伞備备傢家傭佣傯偬傳传傴伛債债傷伤傾倾僂偻僅仅僇戮僉佥僑侨僕仆僞伪僥侥僨偾僱雇價价儀仪儂侬億亿儈侩儉俭儐傧儔俦儕侪儘尽償偿優优儲储儷俪儸㑩儺傩儻傥儼俨兇凶兌兑兒儿兗兖內内兩两冊册冪幂凈净凍冻凜凛凱凯別别刪删剄刭則则剋克剎刹剗刬剛刚剝剥剮剐剴剀創创剷铲劃划劇剧劉刘劊刽劌刿劍剑劏㓥劑剂劚㔉勁劲動动勗勖務务勛勋勝胜勞劳勢势勩勚勱劢勳勋勵励勸劝勻匀匭匦匯汇匱匮區区協协卹恤卻却厙厍厠厕厭厌厲厉厴厣參参叄叁叢丛吒咤吢吣吳吴吶呐呂吕咷啕咼呙員员唄呗唚吣唸念問问啓启啞哑啟启啢唡喎㖞喚唤喨亮喪丧喫吃喬乔單单喲哟嗆呛嗇啬嗊唝嗎吗嗚呜嗩唢嗶哔嘆叹嘍喽嘔呕嘖啧嘗尝嘜唛嘩哗嘮唠嘯啸嘰叽嘵哓嘸呒嘽啴噓嘘噚㖊噝咝噠哒噥哝噦哕噯嗳噲哙噴喷噸吨噹当嚀咛嚇吓嚌哜嚐尝嚕噜嚙啮嚥咽嚦呖嚨咙嚮向嚲亸嚳喾嚴严嚶嘤囀啭囁嗫囂嚣囅冁囈呓囉啰囍禧囑嘱囓啮囪囱圇囵國国圍围園园圓圆圖图團团垵埯埡垭埰采執执堅坚堊垩堖垴堝埚堯尧報报場场塊块塋茔塏垲塒埘塗涂塚冢塢坞塤埙塵尘塹堑墊垫墜坠墮堕墳坟墶垯墻墙墾垦壇坛壋垱壎埙壓压壘垒壙圹壚垆壜坛壞坏壟垄壠垅壢坜壩坝壪塆壯壮壺壶壼壸壽寿夠够夢梦夥伙夾夹奐奂奧奥奩奁奪夺奬奖奮奋奼姹妝妆姊姐姍姗姦奸姪侄娛娱婁娄婦妇婭娅媧娲媯妫媼媪媽妈嫋袅嫗妪嫵妩嫻娴嫿婳嬀妫嬃媭嬈娆嬋婵嬌娇嬙嫱嬝袅嬡嫒嬤嬷嬪嫔嬰婴嬸婶孃娘孌娈孫孙學学孿孪宮宫寢寝實实寧宁審审寫写寬宽寵宠寶宝尅克將将專专尋寻對对導导尷尴屆届屍尸屓屃屜屉屢屡層层屨屦屬属岡冈峴岘島岛峽峡崍崃崑昆崗岗崙仑崢峥崬岽嵐岚嶁嵝嶄崭嶇岖嶔嵚嶗崂嶠峤嶢峣嶧峄嶨峃嶮崄嶴岙嶸嵘嶺岭嶼屿巋岿巒峦巔巅巖岩巰巯帥帅師师帳帐帶带幀帧幃帏幗帼幘帻幟帜幣币幫帮幬帱幹干幾几庫库廁厕廂厢廄厩廈厦廎庼廚厨廝厮廟庙廠厂廡庑廢废廣广廩廪廬庐廳厅廻回弒弑弔吊弳弪張张強强彆别彈弹彌弥彎弯彙汇彞彝彠彟彥彦彿佛後后徑径從从徠徕復复徬彷徵征徹彻恆恒恥耻悅悦悞悮悳德悵怅悶闷悽凄惡恶惱恼惲恽惻恻愛爱愜惬愨悫愴怆愷恺愾忾慄栗慇殷態态慍愠慘惨慚惭慟恸慣惯慤悫慪怄慫怂慮虑慳悭慶庆慼戚慾欲憂忧憊惫憐怜憑凭憒愦憖慭憚惮憤愤憫悯憮怃憲宪憶忆懃勤懇恳應应懌怿懍懔懞蒙懟怼懣懑懨恹懮忧懲惩懶懒懷怀懸悬懺忏懼惧懾慑戀恋戇戆戔戋戧戗戩戬戰战戱戯戲戏戶户拋抛挩捝挾挟捨舍捫扪捲卷掃扫掄抡掗挜掙挣掛挂採采揀拣揚扬換换揮挥搆构損损搖摇搗捣搥捶搧扇搨拓搵揾搶抢搾榨摀捂摑掴摜掼摟搂摯挚摳抠摶抟摺折摻掺撈捞撏挦撐撑撓挠撚捻撝㧑撟挢撢掸撣掸撥拨撫抚撲扑撳揿撻挞撾挝撿捡擁拥擄掳擇择擊击擋挡擓㧟擔担據据擠挤擣捣擬拟擯摈擰拧擱搁擲掷擴扩擷撷擺摆擻擞擼撸擾扰攄摅攆撵攏拢攔拦攖撄攙搀攛撺攜携攝摄攢攒攣挛攤摊攪搅攬揽敗败敘叙敵敌數数斂敛斃毙斆敩斕斓斬斩斷断於于昇升時时晉晋晝昼暈晕暉晖暘旸暢畅暫暂暱昵曄晔曆历曇昙曉晓曏向曖暧曠旷曨昽曬晒書书會会朧胧東东枒丫柵栅桿杆梔栀梘枧條条梟枭梲棁棄弃棖枨棗枣棟栋棡㭎棧栈棲栖棶梾椏桠楊杨楓枫楨桢業业極极榖谷榪杩榮荣榲榅榿桤構构槍枪槓杠槖橐槤梿槧椠槨椁槳桨樁桩樂乐樅枞樑梁樓楼標标樞枢樣样樸朴樹树樺桦橈桡橋桥機机橢椭橫横檁檩檉柽檔档檜桧檝楫檟槚檢检檣樯檮梼檯台檳槟檸柠檻槛櫃柜櫓橹櫚榈櫛栉櫝椟櫞橼櫟栎櫥橱櫧槠櫨栌櫪枥櫫橥櫬榇櫱蘖櫳栊櫸榉櫺棂櫻樱欄栏權权欏椤欒栾欖榄欞棂欵款欽钦歎叹歐欧歛敛歟欤歡欢歲岁歷历歸归歿殁殘残殞殒殤殇殨㱮殫殚殮殓殯殡殰㱩殲歼殺杀殼壳毀毁毆殴毬球毿毵氂牦氈毡氌氇氣气氫氢氬氩氳氲氹凼氾泛汎泛汙污決决沍冱沒没沖冲況况洩泄洶汹浹浃涇泾涼凉淒凄淚泪淥渌淨净淪沦淵渊淶涞淺浅渙涣減减渢沨渦涡測测渾浑湊凑湞浈湧涌湯汤溈沩準准溝沟溫温溮浉溳涢溼湿滄沧滅灭滌涤滎荥滬沪滯滞滲渗滷卤滸浒滻浐滾滚滿满漁渔漊溇漚沤漢汉漣涟漬渍漲涨漵溆漸渐漿浆潁颍潑泼潔洁潙沩潛潜潤润潯浔潰溃潷滗潿涠澀涩澆浇澇涝澐沄澗涧澠渑澤泽澦滪澩泶澮浍澱淀濁浊濃浓濕湿濘泞濚溁濜浕濟济濤涛濫滥濬浚濰潍濱滨濺溅濼泺濾滤瀂澛瀅滢瀆渎瀇㲿瀉泻瀋沈瀏浏瀕濒瀘泸瀝沥瀟潇瀠潆瀦潴瀧泷瀨濑瀰弥瀲潋瀾澜灃沣灄滠灑洒灕漓灘滩灝灏灠漤灣湾灤滦灧滟災灾為为烏乌烴烃無无煉炼煒炜煙烟煢茕煥焕煩烦煬炀煱㶽熅煴熒荧熗炝熱热熲颎熾炽燁烨燄焰燈灯燉炖燐磷燒烧燙烫燜焖營营燦灿燬毁燭烛燴烩燶㶶燻熏燼烬燾焘燿耀爍烁爐炉爛烂爭争爲为爺爷爾尔牀床牆墙牋笺牘牍牽牵犖荦犢犊犧牺狀状狹狭狽狈猙狰猶犹猻狲獁犸獃呆獄狱獅狮獎奖獨独獪狯獫猃獮狝獰狞獱㺍獲获獵猎獷犷獸兽獺獭獻献獼猕玀猡現现琺珐琿珲瑋玮瑒玚瑣琐瑤瑶瑩莹瑪玛瑯琅瑲玱璉琏璡琎璣玑璦瑷璫珰環环璵玙璽玺瓊琼瓏珑瓔璎瓚瓒甌瓯甕瓮產产産产畝亩畢毕畫画異异當当疇畴疊叠痀佝痙痉痠酸痾疴瘂痖瘋疯瘍疡瘓痪瘞瘗瘡疮瘧疟瘮瘆瘲疭瘺瘘瘻瘘療疗癆痨癇痫癉瘅癒愈癘疠癟瘪癡痴癢痒癤疖癥症癧疬癩癞癬癣癭瘿癮瘾癰痈癱瘫癲癫發发皁皂皚皑皰疱皸皲皺皱盃杯盜盗盞盏盡尽監监盤盘盧卢盪荡眞真眥眦眾众睏困睜睁睞睐睪睾瞇眯瞘眍瞜䁖瞞瞒瞭了瞶瞆瞼睑矓眬矚瞩矯矫砲炮硏研硜硁硤硖硨砗硯砚碩硕碭砀碸砜確确碼码磑硙磚砖磣碜磧碛磯矶磽硗磾䃅礄硚礆硷礎础礙碍礡礴礦矿礪砺礫砾礬矾礮炮礱砻祕秘祿禄禍祸禎祯禕祎禡祃禦御禪禅禮礼禰祢禱祷禿秃秈籼稅税稈秆稏䅉稜棱稟禀種种稱称穀谷穇䅟穌稣積积穎颖穠秾穡穑穢秽穩稳穫获穭稆窩窝窪洼窮穷窯窑窵窎窶窭窺窥竄窜竅窍竇窦竈灶竊窃竪竖競竞筆笔筍笋筧笕筴䇲箇个箋笺箎篪箏筝箝钳節节範范築筑篋箧篔筼篤笃篩筛篳筚簀箦簆筘簍篓簞箪簡简簣篑簫箫簷檐簹筜簽签簾帘籃篮籌筹籐藤籙箓籛篯籜箨籟籁籠笼籤签籩笾籪簖籬篱籮箩籲吁粧妆粵粤糝糁糞粪糧粮糰团糲粝糴籴糶粜糹纟糾纠紀纪紂纣約约紅红紆纡紇纥紈纨紉纫紋纹納纳紐纽紓纾純纯紕纰紖纼紗纱紘纮紙纸級级紛纷紜纭紝纴紡纺紬䌷紮扎細细紱绂紲绁紳绅紵纻紹绍紺绀紼绋紿绐絀绌終终絃弦組组絅䌹絆绊絎绗結结絕绝絛绦絝绔絞绞絡络絢绚給给絨绒絰绖統统絲丝絳绛絶绝絹绢綁绑綃绡綆绠綈绨綉绣綌绤綏绥綐䌼綑捆經经綜综綞缍綠绿綢绸綣绻綫线綬绶維维綯绹綰绾綱纲網网綳绷綴缀綵彩綸纶綹绺綺绮綻绽綽绰綾绫綿绵緄绲緇缁緊紧緋绯緑绿緒绪緓绬緔绱緗缃緘缄緙缂線线緝缉緞缎締缔緡缗緣缘緦缌編编緩缓緬缅緯纬緱缑緲缈練练緶缏緹缇緻致縈萦縉缙縊缢縋缒縐绉縑缣縕缊縗缞縛缚縝缜縞缟縟缛縣县縧绦縫缝縭缡縮缩縱纵縲缧縳䌸縴纤縵缦縶絷縷缕縹缥總总績绩繃绷繅缫繆缪繒缯織织繕缮繚缭繞绕繡绣繢缋繩绳繪绘繫系繭茧繮缰繯缳繰缲繳缴繸䍁繹绎繼继繽缤繾缱繿䍀纈缬纊纩續续纍累纏缠纓缨纔才纖纤纘缵纜缆缽钵罃䓨罈坛罌罂罎坛罣挂罰罚罵骂罷罢羅罗羆罴羈羁羋芈羣群羥羟羨羡義义羶膻習习翫玩翬翚翹翘翺翱翽翙耬耧耮耢聖圣聞闻聯联聰聪聲声聳耸聵聩聶聂職职聹聍聽听聾聋肅肃脅胁脈脉脛胫脣唇脫脱脹胀腎肾腖胨腡脶腦脑腫肿腳脚腸肠膃腽膕腘膚肤膞䏝膠胶膩腻膽胆膾脍膿脓臉脸臍脐臏膑臘腊臚胪臟脏臠脔臢臜臥卧臨临臺台與与興兴舉举舊旧舖铺艙舱艤舣艦舰艫舻艱艰艷艳芻刍苎苧苧苎茲兹荊荆荳豆莊庄莖茎莢荚莧苋菓果華华菸烟萇苌萊莱萬万萵莴葉叶葒荭著着葤荮葦苇葯药葷荤蒐搜蒓莼蒔莳蒞莅蒼苍蓀荪蓆席蓋盖蓮莲蓯苁蓽荜蔔卜蔞蒌蔣蒋蔥葱蔦茑蔭荫蔴麻蕁荨蕆蒇蕎荞蕒荬蕓芸蕕莸蕘荛蕢蒉蕩荡蕪芜蕭萧蕷蓣薀蕰薈荟薊蓟薌芗薑姜薔蔷薘荙薟莶薦荐薩萨薳䓕薴苧薺荠藉借藍蓝藎荩藝艺藥药藪薮藭䓖藴蕴藶苈藷薯藹蔼藺蔺蘀萚蘄蕲蘆芦蘇苏蘊蕴蘋苹蘚藓蘞蔹蘢茏蘭兰蘺蓠蘿萝虆蔂處处虛虚虜虏號号虧亏虯虬蛺蛱蛻蜕蜆蚬蝕蚀蝟猬蝦虾蝨虱蝸蜗螄蛳螞蚂螢萤螮䗖螻蝼螿螀蟄蛰蟈蝈蟎螨蟣虮蟬蝉蟯蛲蟲虫蟶蛏蟻蚁蠅蝇蠆虿蠍蝎蠐蛴蠑蝾蠔蚝蠟蜡蠣蛎蠧蠹蠨蟏蠱蛊蠶蚕蠻蛮衆众衊蔑術术衚胡衛卫衝冲袞衮袴绔裊袅裏里補补裝装裡里製制複复褌裈褘袆褲裤褳裢褸褛褻亵襇裥襏袯襖袄襝裣襠裆襤褴襪袜襬䙓襯衬襲袭襴襕覈核見见覎觃規规覓觅視视覘觇覡觋覥觍覦觎親亲覬觊覯觏覲觐覷觑覺觉覽览覿觌觀观觴觞觶觯觸触訁讠訂订訃讣計计訊讯訌讧討讨訐讦訒讱訓训訕讪訖讫託托記记訛讹訝讶訟讼訢䜣訣诀訥讷訩讻訪访設设許许訴诉訶诃診诊註注証证詁诂詆诋詎讵詐诈詒诒詔诏評评詖诐詗诇詘诎詛诅詞词詠咏詡诩詢询詣诣試试詩诗詫诧詬诟詭诡詮诠詰诘話话該该詳详詵诜詼诙詿诖誄诔誅诛誆诓誇夸誌志認认誑诳誒诶誕诞誘诱誚诮語语誠诚誡诫誣诬誤误誥诰誦诵誨诲說说説说誰谁課课誶谇誹诽誼谊誾訚調调諂谄諄谆談谈諉诿請请諍诤諏诹諑诼諒谅論论諗谂諛谀諜谍諝谞諞谝諡谥諢诨諤谔諦谛諧谐諫谏諭谕諮谘諱讳諳谙諶谌諷讽諸诸諺谚諼谖諾诺謀谋謁谒謂谓謄誊謅诌謊谎謎谜謐谧謔谑謖谡謗谤謙谦謚谥講讲謝谢謠谣謡谣謨谟謫谪謬谬謭谫謳讴謹谨謾谩譁哗譅䜧證证譎谲譏讥譖谮識识譙谯譚谭譜谱譟噪譫谵譯译議议譴谴護护譸诪譽誉譾谫讀读變变讋詟讌䜩讎雠讒谗讓让讕谰讖谶讚赞讜谠讞谳豈岂豎竖豐丰豔艳豬猪豶豮貍狸貓猫貙䝙貝贝貞贞貟贠負负財财貢贡貧贫貨货販贩貪贪貫贯責责貯贮貰贳貲赀貳贰貴贵貶贬買买貸贷貺贶費费貼贴貽贻貿贸賀贺賁贲賂赂賃赁賄贿賅赅資资賈贾賊贼賑赈賒赊賓宾賕赇賙赒賚赉賜赐賞赏賠赔賡赓賢贤賣卖賤贱賦赋賧赕質质賫赍賬账賭赌賰䞐賴赖賵赗賸剩賺赚賻赙購购賽赛賾赜贄贽贅赘贇赟贈赠贊赞贋赝贍赡贏赢贐赆贓赃贔赑贖赎贗赝贛赣贜赃赬赪趕赶趙赵趨趋趲趱跡迹跤交跼局踐践踡蜷踰逾踴踊蹌跄蹕跸蹟迹蹣蹒蹤踪蹧糟蹺跷躂跶躉趸躊踌躋跻躍跃躑踯躒跞躓踬躕蹰躚跹躡蹑躥蹿躦躜躪躏軀躯車车軋轧軌轨軍军軑轪軒轩軔轫軛轭軟软軤轷軫轸軲轱軸轴軹轵軺轺軻轲軼轶軾轼較较輅辂輇辁輈辀載载輊轾輒辄輓挽輔辅輕轻輛辆輜辎輝辉輞辋輟辍輥辊輦辇輩辈輪轮輬辌輯辑輳辏輸输輻辐輾辗輿舆轀辒轂毂轄辖轅辕轆辘轉转轍辙轎轿轔辚轝舆轟轰轡辔轢轹轤轳辦办辭辞辮辫辯辩農农迴回逕迳這这連连週周進进遊游運运過过達达違违遙遥遜逊遞递遠远適适遯遁遲迟遷迁選选遺遗遼辽邁迈還还邇迩邊边邏逻邐逦郟郏郵邮鄆郓鄉乡鄒邹鄔邬鄖郧鄧邓鄭郑鄰邻鄲郸鄴邺鄶郐鄺邝酇酂酈郦醃腌醖酝醜丑醞酝醫医醬酱醱酦醼宴釀酿釁衅釃酾釅酽釋释釐厘釒钅釓钆釔钇釕钌釗钊釘钉釙钋針针釣钓釤钐釦扣釧钏釩钒釵钗釷钍釹钕釺钎鈀钯鈁钫鈃钘鈄钭鈈钚鈉钠鈍钝鈎钩鈐钤鈑钣鈒钑鈔钞鈕钮鈞钧鈣钙鈥钬鈦钛鈧钪鈮铌鈰铈鈳钶鈴铃鈷钴鈸钹鈹铍鈺钰鈽钸鈾铀鈿钿鉀钾鉅钜鉈铊鉉铉鉋铇鉍铋鉑铂鉕钷鉗钳鉚铆鉛铅鉞钺鉢钵鉤钩鉦钲鉨鿭鉬钼鉭钽鉶铏鉸铰鉺铒鉻铬鉿铪銀银銃铳銅铜銍铚銑铣銓铨銖铢銘铭銚铫銛铦銜衔銠铑銣铷銥铱銦铟銨铵銩铥銪铕銫铯銬铐銱铞銲焊銳锐銷销銹锈銻锑銼锉鋁铝鋃锒鋅锌鋇钡鋌铤鋏铗鋒锋鋙铻鋝锊鋟锓鋣铘鋤锄鋥锃鋦锔鋨锇鋩铓鋪铺鋭锐鋮铖鋯锆鋰锂鋱铽鋶锍鋸锯鋼钢錁锞錄录錆锖錇锫錈锩錏铔錐锥錒锕錕锟錘锤錙锱錚铮錛锛錟锬錠锭錡锜錢钱錦锦錨锚錩锠錫锡錮锢錯错録录錳锰錶表錸铼鍀锝鍁锨鍃锪鍆钔鍇锴鍈锳鍊炼鍋锅鍍镀鍔锷鍘铡鍚钖鍛锻鍠锽鍤锸鍥锲鍩锘鍬锹鍰锾鍵键鍶锶鍺锗鍾钟鎂镁鎄锿鎇镅鎊镑鎔镕鎖锁鎗枪鎘镉鎚锤鎛镈鎡镃鎢钨鎣蓥鎦镏鎧铠鎩铩鎪锼鎬镐鎮镇鎰镒鎲镋鎳镍鎵镓鎶鿔鎸镌鎿镎鏃镞鏇镟鏈链鏌镆鏍镙鏐镠鏑镝鏗铿鏘锵鏜镗鏝镘鏞镛鏟铲鏡镜鏢镖鏤镂鏨錾鏰镚鏵铧鏷镤鏹镪鏺䥽鏽锈鐃铙鐋铴鐐镣鐒铹鐓镦鐔镡鐘钟鐙镫鐝镢鐠镨鐦锎鐧锏鐨镄鐫镌鐮镰鐯䦃鐲镯鐳镭鐵铁鐶镮鐸铎鐺铛鐿镱鑄铸鑈鿭鑊镬鑌镔鑑鉴鑒鉴鑔镲鑕锧鑞镴鑠铄鑣镳鑥镥鑭镧鑰钥鑱镵鑲镶鑷镊鑹镩鑼锣鑽钻鑾銮鑿凿钁䦆長长門门閂闩閃闪閆闫閈闬閉闭開开閌闶閎闳閏闰閑闲閒闲間间閔闵閘闸閡阂関关閣阁閥阀閧哄閨闺閩闽閫阃閬阆閭闾閱阅閲阅閶阊閹阉閻阎閼阏閽阍閾阈閿阌闃阒闆板闇暗闈闱闊阔闋阕闌阑闍阇闐阗闒阘闓闿闔阖闕阙闖闯闘斗關关闞阚闠阓闡阐闢辟闤阛闥闼阨厄阪坂陘陉陝陕陞升陣阵陰阴陳陈陸陆陽阳隄堤隉陧隊队階阶隕陨際际隨随險险隱隐隴陇隸隶隻只雋隽雖虽雙双雛雏雜杂雞鸡離离難难雲云電电霑沾霢霡霧雾霽霁靂雳靄霭靆叇靈灵靉叆靚靓靜静靦腼靨靥靷纼鞀鼗鞏巩鞝绱鞽鞒韁缰韃鞑韉鞯韋韦韌韧韍韨韓韩韙韪韜韬韞韫韮韭韻韵響响頁页頂顶頃顷項项順顺頇顸須须頊顼頌颂頎颀頏颃預预頑顽頒颁頓顿頗颇領领頜颌頡颉頤颐頦颏頭头頮颒頰颊頲颋頴颕頷颔頸颈頹颓頻频頽颓顆颗題题額额顎颚顏颜顒颙顓颛顔颜願愿顙颡顛颠類类顢颟顥颢顧顾顫颤顬颥顯显顰颦顱颅顳颞顴颧風风颭飐颮飑颯飒颱台颳刮颶飓颸飔颺飏颻飖颼飕飀飗飄飘飆飙飈飚飛飞飠饣飢饥飣饤飥饦飩饨飪饪飫饫飭饬飯饭飲饮飴饴飼饲飽饱飾饰飿饳餃饺餄饸餅饼餉饷養养餌饵餎饹餏饻餑饽餒馁餓饿餕馂餖饾餘余餚肴餛馄餜馃餞饯餡馅館馆餬糊餱糇餳饧餵喂餶馉餷馇餺馎餼饩餽馈餾馏餿馊饁馌饃馍饅馒饈馐饉馑饊馓饋馈饌馔饑饥饒饶饗飨饜餍饞馋饢馕馬马馭驭馮冯馱驮馳驰馴驯馹驲駁驳駐驻駑驽駒驹駔驵駕驾駘骀駙驸駛驶駝驼駟驷駡骂駢骈駭骇駰骃駱骆駸骎駿骏騁骋騂骍騅骓騌骔騍骒騎骑騏骐騖骛騙骗騤骙騧䯄騫骞騭骘騮骝騰腾騶驺騷骚騸骟騾骡驀蓦驁骜驂骖驃骠驄骢驅驱驊骅驌骕驍骁驏骣驕骄驗验驚惊驛驿驟骤驢驴驤骧驥骥驦骦驪骊驫骉骯肮髏髅髒脏體体髕髌髖髋髮发鬀剃鬆松鬍胡鬚须鬢鬓鬥斗鬧闹鬨哄鬩阋鬭斗鬮阄鬱郁鬹鬶魎魉魘魇魚鱼魛鱽魢鱾魨鲀魯鲁魴鲂魷鱿魺鲄鮁鲅鮃鲆鮊鲌鮋鲉鮍鲏鮎鲇鮐鲐鮑鲍鮒鲋鮓鲊鮚鲒鮜鲘鮝鲞鮞鲕鮣䲟鮦鲖鮪鲔鮫鲛鮭鲑鮮鲜鮳鲓鮶鲪鮺鲝鯀鲧鯁鲠鯇鲩鯉鲤鯊鲨鯒鲬鯔鲻鯕鲯鯖鲭鯛鲷鯝鲴鯡鲱鯢鲵鯤鲲鯧鲳鯨鲸鯪鲮鯫鲰鯰鲶鯴鲺鯷鳀鯽鲫鯿鳊鰁鳈鰂鲗鰃鳂鰆䲠鰈鲽鰉鳇鰍鳅鰏鲾鰐鳄鰒鳆鰓鳃鰜鳒鰟鳑鰠鳋鰣鲥鰥鳏鰧䲢鰨鳎鰩鳐鰭鳍鰮鳁鰱鲢鰲鳌鰳鳓鰵鳘鰷鲦鰹鲣鰺鲹鰻鳗鰼鳛鰾鳔鱂鳉鱅鳙鱈鳕鱉鳖鱒鳟鱔鳝鱖鳜鱗鳞鱘鲟鱝鲼鱟鲎鱠鲙鱣鳣鱤鳡鱧鳢鱨鲿鱭鲚鱯鳠鱷鳄鱸鲈鱺鲡鳥鸟鳧凫鳩鸠鳬凫鳲鸤鳳凤鳴鸣鳶鸢鳾䴓鴆鸩鴇鸨鴉鸦鴒鸰鴕鸵鴛鸳鴝鸲鴞鸮鴟鸱鴣鸪鴦鸯鴨鸭鴯鸸鴰鸹鴴鸻鴷䴕鴻鸿鴿鸽鵁䴔鵂鸺鵃鸼鵐鹀鵑鹃鵒鹆鵓鹁鵜鹈鵝鹅鵠鹄鵡鹉鵪鹌鵬鹏鵮鹐鵯鹎鵲鹊鵷鹓鵾鹍鶄䴖鶇鸫鶉鹑鶊鹒鶓鹋鶖鹙鶘鹕鶚鹗鶡鹖鶥鹛鶩鹜鶪䴗鶬鸧鶯莺鶲鹟鶴鹤鶹鹠鶺鹡鶻鹘鶼鹣鷀鹚鷁鹢鷂鹞鷄鸡鷈䴘鷊鹝鷓鹧鷖鹥鷗鸥鷙鸷鷚鹨鷥鸶鷦鹪鷫鹔鷯鹩鷲鹫鷳鹇鷸鹬鷹鹰鷺鹭鷽鸴鷿䴙鸂㶉鸇鹯鸌鹱鸏鹲鸕鸬鸘鹴鸚鹦鸛鹳鸝鹂鸞鸾鹵卤鹹咸鹺鹾鹼碱鹽盐麗丽麤粗麥麦麩麸麯曲麴麹麵面麼么麽么黃黄黌黉點点黨党黲黪黴霉黶黡黷黩黽黾黿鼋鼇鳌鼈鳖鼉鼍鼕冬鼴鼹齊齐齋斋齎赍齏齑齒齿齔龀齕龁齗龂齙龅齜龇齟龃齠龆齡龄齣出齦龈齧啮齩咬齪龊齬龉齲龋齶腭齷龌龍龙龎厐龐庞龑䶮龔龚龕龛龜龟';
  const simplified = new Map();
  for (let i=0; i<variants.length; i+=2) simplified.set(variants[i],variants[i+1]);
  const searchKey = text => text.normalize('NFKC').toLowerCase().replace(/[\u3400-\u9fff]/g, c => simplified.get(c) || c);
  const matches = fields => searchKey(fields.join(' ')).includes(searchKey(query));
  const cueMatches = (item, cue) => matches([cueLabel(item, cue), cueKinds[cue.kind], cue.text, ...(cue.tags || [])]);
  const pickMatches = pick => matches([pick.reason, pick.use, discoveryKinds[pick.kind], ...sourcesOf(pick), ...(pick.tags || [])]);
  function matchesSearch(item) {
    if (!query) return true;
    if (matches([item.name, item.visual_review?.event,item.overview?.summary, ...Object.values(item.moments||{}).map(m=>m.label), explain(item)])) return true;
    if (item.preview_unavailable || !item.analysis) return false;
    const highlight = confirmedHighlight(item);
    return matches([retentionOf(item)?.reason, highlight?.reason, highlight?.label,
      item.context?.mode === 'screen' ? '录屏' : '']) || currentPicks(item).some(pickMatches) || cuesOf(item).some(cue => cueMatches(item, cue));
  }
  const discoveryOf = item => !item.preview_unavailable && item.analysis && item.segment_plan &&
    item.discovery?.key === item.segment_plan.key ? item.discovery : null;
  const strategies = {review:'建议复核', copy:'重复副本'};
  function retentionOf(item) {
    if (!item.analysis || item.preview_unavailable) return null;
    // Only an extra, byte-identical file with a retained peer can get this suggestion.
    if (state.status === 'review' && !state.round && item.recommendation === 'discard' && statusOf(item) === 'discard') {
      const group = state.groups.find(g => g.kind === 'exact' && g.ids.slice(1).includes(item.id));
      const original = group && state.items.find(other => other.id === group.ids[0]);
      if (original?.analysis && original.sha256 && original.sha256 === item.sha256 && statusOf(original) === 'keep') {
        return {mode:'copy', reason:'与组内首份文件完全相同。先确认要保留的那份，再决定如何处理这个副本。'};
      }
      return {mode:'review', reason:'这份文件仍在待删除列表，同组首份未确认保留。整理前请先核对，至少保留一份。'};
    }
    if (item.selection === 'review') return {mode:'review', reason:'你已将这段视频标记为待确认，原片留在原位。'};
    return discoveryOf(item)?.retention;
  }
  const secondsText = value => value < .1 ? '不足 0.1 秒' : Number(value.toFixed(1)) + ' 秒';
  const lengthOf = picks => picks.reduce((total, p) => total + p.end - p.at, 0);
  function currentPicks(item) {
    const review = discoveryOf(item);
    return (review?.picks || []).map(original => ({...original, ...review.trims?.[original.id], original}))
      .filter(pick => inBounds(pick, item.analysis.duration)).sort((a, b) => a.at - b.at);
  }
  // The player alone attaches verified speech to the selected source ranges.
  function voiceAdvice(item, cues, picks) {
    const context = item.context;
    const ranked = new Map();
    if (!context) return ranked;
    const lines = new Map(cues.filter(c => ['speech','ambient'].includes(c.kind)).map(c => [c.id,c]));
    const accept = (id, why, pick) => {
      const cue = lines.get(id);
      if (!cue || ranked.has(cue) || !why?.trim()) return;
      if (pick && (pick.at > cue.at || pick.end < cue.end)) return;
      ranked.set(cue, why);
    };
    if (context.reviewed) {
      for (const p of picks) {
        if (!p.manual && p.sources?.some(k => k === 'speech' || k === 'ambient'))
          for (const id of p.cues || []) accept(id, p.reason, p);
      }
    }
    for (const row of context.voice_review || []) accept(row.cue, row.reason);
    return ranked;
  }

  const containsCue = (p, c) => p.at <= c.at && p.end >= c.end;
  function cueBounds(cue, picks, duration) {
    let at = Math.max(0, Math.floor((cue.at - .2)*10 + 1e-7)/10);
    let end = Math.min(duration, Math.ceil((cue.end + .3)*10 - 1e-7)/10);
    // Leading/trailing room should never merge unrelated neighbouring picks.
    for (const p of picks) {
      if (p.end <= cue.at) at = Math.max(at, p.end);
      if (p.at >= cue.end) end = Math.min(end, p.at);
    }
    return {at,end};
  }

  function srtText(lines) {
    const stamp = n => {
      const ms = Math.round(n * 1000);
      return [Math.floor(ms/3600000), Math.floor(ms/60000)%60, Math.floor(ms/1000)%60]
        .map(n => String(n).padStart(2,'0')).join(':') + ',' + String(ms%1000).padStart(3,'0');
    };
    return lines.map((c, i) => [i+1, stamp(c.at)+' --> '+stamp(c.end),
      c.text.replace(/[\r\n]+/g, ' ').trim(), ''].join('\r\n')).join('\r\n');
  }
  function saveSubtitles(item, lines) {
    const url = URL.createObjectURL(new Blob(['\uFEFF',srtText(lines)], {type:'application/x-subrip;charset=utf-8'}));
    const link = node('a');
    link.href = url;
    link.download = item.name.replace(/\.[^.]+$/, '') + '.srt';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  let quickRate = 8;
  // Learn per video in this view only. Never change the preferred speed,
  // selection, export or other cards because one decoder fell behind.
  const slowSkims = new WeakSet();
  const skimRate = item => quickRate===8 && slowSkims.has(item) ? 4 : quickRate;
  const skimMeters = new Map();
  const momentTitle = (item,p) => {
    const seen = item.moments?.[p.id];
    if (seen?.label && seen.at>=p.at && seen.at<p.end) return seen.label;
    if (p.manual) return '我记下的';
    if (p.original && (p.original.at!==p.at || p.original.end!==p.end)) return '手调片段';
    return p.tags?.slice(0,2).join(' · ') || p.label || pickSource(p)[1];
  };

  // One schedule drives both duration estimates and continuous source playback.
  // Playback speed has no effect on highlights, export ranges or file decisions.
  function skimPlan(item, picks, speed) {
    const {duration} = item.analysis;
    // Both lists are in source order. Old overview speed hints supply labels
    // only. The current selection is the single source of truth for 1×.
    const sections = item.overview?.sections || [];
    const boundaries = new Set([0,duration]);
    for (const {at,end} of [...picks,...sections]) {
      if (at>0 && at<duration) boundaries.add(at);
      if (end>0 && end<duration) boundaries.add(end);
    }
    const times = [...boundaries].sort((a,b)=>a-b);
    const spans = [];
    let pickIndex=0, sectionIndex=0, seconds=0;
    for (let i=1; i<times.length; i++) {
      const at=times[i-1], end=times[i];
      while (picks[pickIndex]?.end<=at) pickIndex++;
      while (sections[sectionIndex]?.end<=at) sectionIndex++;
      const pick=picks[pickIndex], section=sections[sectionIndex];
      const selected=pick?.at<=at;
      const rate=selected?1:speed;
      const label=selected ? momentTitle(item,pick) :
        section?.at<=at ? section.label : '非精选';
      const last=spans.at(-1);
      if (last && last.rate===rate && last.label===label) last.end=end;
      else spans.push({at,end,rate,label});
      seconds+=(end-at)/rate;
    }
    return {spans,seconds};
  }

  function rememberRange(item, preview, cursor) {
    const {duration} = item.analysis;
    const t = Math.max(0,Math.min(duration,cursor));
    if (preview.picks.some(p=>p.at<=t && (t<p.end || t===duration && p.end===t))) return;
    let at=Math.max(0,t-3), end=Math.min(duration,t+3);
    const cue=preview.cues.find(c=>c.kind==='speech' && c.at<=t && t<c.end && c.end-c.at<=12);
    if (cue) {
      at=Math.max(0,Math.min(at,cue.at-.2));
      end=Math.min(duration,Math.max(end,cue.end+.2));
    }
    // Don't silently replace adjacent AI picks and their explanations with a merged pick.
    for (const p of preview.picks) {
      if (p.end<=t) at=Math.max(at,p.end);
      if (p.at>t) end=Math.min(end,p.at);
    }
    return {at,end};
  }

  function addAdvice(item, meta, advice, detail) {
    const summary = ['copy','review'].includes(advice.mode) ? advice.reason :
      item.overview?.summary || item.visual_review?.reason || advice.reason;
    if (!item.comparison && statusOf(item)==='keep') {
      const count=currentPicks(item).length;
      if (item.library_use && !count) {
        meta.append(node('span','badge', (item.selection?'已选保留':'AI 建议保留')+' · 整段可用'));
        detail.append(node('p','muted','素材库直接引用原片，不另存副本。'+
          (item.library_use==='route'?'一键成片时可整段加速，写「保留原速」即可取消。':'')));
      } else if (count) {
        meta.append(node('span','badge','局部精彩 · '+count+' 段'));
      }
    }
    meta.append(node('p','video-story',summary));
    if (summary!==advice.reason) detail.append(node('p','',advice.reason));
    const selected=lengthOf(currentPicks(item));
    if (selected) detail.append(node('p','muted','精选共 '+secondsText(selected)+'，导出时保留原声和原速。'));
  }
  const personalHighlight = item => ['expression', 'interaction', 'memory'].includes(confirmedHighlight(item)?.kind);
  function representative(item) {
    const {duration, skim_start, skim_seconds} = item.analysis;
    const segment = item.segments?.representative;
    if (inBounds(segment, duration)) return segment;
    // Older workspaces have a skim window and optional moments, without verified highlights.
    const legacy = item.visual_review?.moments?.find(moment => moment.kind === 'representative' && inBounds(moment, duration));
    if (legacy) return {...legacy, source: 'fallback'};
    const skim = {at: skim_start, end: Math.min(duration, skim_start + skim_seconds), source: 'fallback'};
    return inBounds(skim, duration) ? skim : null;
  }
  const asset = (item, name) => base + 'video-asset/' + item.id + '/' + name;
  const size = bytes => (bytes / 1048576).toFixed(1) + ' MiB';
  const button = (label, handler, className = '') => {
    const element = node('button', className, label);
    element.type = 'button';
    element.onclick = handler;
    return element;
  };

  const iconPaths = {
    search: 'M20 20l-4.4-4.4M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
    play: 'M7 4.8a1 1 0 0 1 1.5-.86l12 7.2a1 1 0 0 1 0 1.72l-12 7.2A1 1 0 0 1 7 19.2Z',
    pause: 'M5 4h5v16H5zM14 4h5v16h-5z',
    muted: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
    volume: 'M3 9h4l5-4v14l-5-4H3z M16 9q3 3 0 6 M19 6q6 6 0 12',
    save: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
    replay: 'M3 4v6h6M4 10a8 8 0 1 1 1 7',
    close: 'M5 5l14 14M5 19 19 5',
  };
  function setIcon(element, action) {
    if (element.dataset.icon === action) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', iconPaths[action]);
    if (action !== 'play' && action !== 'pause') {
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    element.replaceChildren(svg);
    element.dataset.icon = action;
  }

  function withIcon(control, action) {
    const icon = node('span');
    setIcon(icon, action);
    control.prepend(icon);
    return control;
  }

  const folderLocked = () => document.body.hasAttribute('data-audio-locked');
  async function postVideo(action, value, signal) {
    if (folderLocked()) throw Error('正在分析声音，本文件夹暂时只读。');
    const response = await fetch(base + 'video/' + action, {
      signal,
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({...value, revision: state.revision}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '操作失败');
    return result;
  }

  async function update(action, value = {}) {
    if (saving) return;
    if (action === 'prepare') {
      stopPreview();
      return beginVideo(state.revision, state.speech_ready);
    }
    saving = true;
    message = '';
    if (action === 'queue' || action === 'choose') main.inert = true;
    try {
      state = await postVideo(action, value);
      if (action === 'done') {
        location.assign(deskUrl());
        return;
      }
      if (action === 'confirm' && state.excerpts?.length) {
        message = '已另存 ' + state.excerpts.length + ' 个 MP4，可在所选目录下的「精选片段」中查看。';
      }
      if (action === 'restore' && state.status === 'review') message = '已还原，视频已回到「独立视频」。';
    } catch (error) {
      message = error.message;
      state = await stateRequest().catch(() => state);
    } finally {
      main.inert = false;
      saving = false;
      draw();
    }
  }


  function stopPreview() {

    if (!activePreview) return;
    const {video, timeline} = activePreview;
    activePreview.dispose?.();
    activePreview = null;
    playbackSegments.delete(video);
    timeline.selectSegment(null);
    video.pause();
    video.removeAttribute('src');
    video.load();
    timeline.updatePosition(0);
  }

  function openDialog(titleText, content, release) {
    if (!release) stopPreview();
    returnFromDialog = release;
    dialog.replaceChildren();
    const heading = node('header');
    const close = button('', () => {
      if (saving) return;
      dialog.close();
      releaseDialog();
    }, 'video-close');
    close.setAttribute('aria-label', '关闭');
    close.title = '关闭';
    setIcon(close, 'close');
    heading.append(node('strong', '', titleText), close);
    dialog.append(heading, content);
    dialog.showModal();
  }

  function cueSegment(video, segment) {
    playbackSegments.set(video, segment);
    video.currentTime = segment.at;
    video.dispatchEvent(new Event('reviewsegmentchange'));
  }

  // Single-decoder fallback for devices where preloading is unavailable.
  function holdOutgoingFrame(video) {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, 1080 / Math.max(video.videoWidth, video.videoHeight));
    const frame = node('canvas', 'video-dissolve');
    frame.width = Math.round(video.videoWidth * scale);
    frame.height = Math.round(video.videoHeight * scale);
    frame.setAttribute('aria-hidden', 'true');
    const context = frame.getContext('2d');
    if (!context) return null;
    try {
      context.drawImage(video, 0, 0, frame.width, frame.height);
    } catch {
      return null;
    }
    return frame;
  }

  // A second, paused decoder cues only the next non-contiguous pick. Both
  // pictures share the stage, but only one soundtrack ever runs. Keep the
  // original durations and don't mix two unrelated lines of dialogue.
  function installSequence(item, session, selectPlayer) {
    let queued, tail, animation, clock, ramp;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const release = layer => {
      if (!layer) return;
      if (layer.tagName === 'VIDEO') {
        layer.pause();
        layer.removeAttribute('src');
        layer.load();
      }
      layer.remove();
    };
    const clearTail = () => {
      animation?.cancel?.();
      animation = null;
      release(tail);
      tail = null;
    };
    const reset = () => {
      cancelAnimationFrame(clock);
      clock = undefined;
      release(queued?.player);
      queued = null;
      clearTail();
      ramp = 0;
      session.video.volume = 1;
    };
    const prime = (video, pick) => {
      const player = node('video', 'video-dissolve');
      player.playsInline = true;
      player.preload = 'auto';
      player.muted = true;
      player.style.opacity = '0';
      player.setAttribute('aria-hidden', 'true');
      player.addEventListener('loadedmetadata', () => {
        if (queued?.player === player) player.currentTime = pick.at;
      }, {once:true});
      queued = {player, pick};
      player.src = asset(item, 'play.mp4');
      video.after(player);
    };
    const fadeTail = (opacity, duration) => {
      if (!tail) return;
      if (reduced.matches || !tail.animate || duration < .04) return clearTail();
      animation = tail.animate([{opacity}, {opacity:0}], {
        duration: duration * 1000, easing:'cubic-bezier(.3,.55,.5,1)', fill:'forwards',
      });
      const effect = animation;
      effect.onfinish = () => { if (animation === effect) clearTail(); };
    };
    const nextOf = limit => {
      const index = session.sequence?.indexOf(limit) ?? -1;
      return index >= 0 ? session.sequence[index + 1] : null;
    };
    const move = (video, next, ready, blend) => {
      clearTail();
      // Consecutive cuts share a timebase. Re-seeking the same frame here
      // introduces a visible hitch and briefly interrupts the audio.
      if (Math.abs(next.at - playbackSegments.get(video).end) < .001) {
        playbackSegments.set(video, next);
        video.dispatchEvent(new Event('reviewsegmentchange'));
        return;
      }
      if (!ready) {
        // If the device cannot warm a second decoder, keep one frame over
        // the seek until the incoming image has actually been presented.
        const frame = holdOutgoingFrame(video);
        cueSegment(video, next);
        video.volume = .05;
        ramp = Math.min(.055 * video.playbackRate, (next.end - next.at) / 4);
        if (frame) {
          tail = frame;
          video.after(frame);
          const reveal = () => { if (tail === frame) fadeTail(1, blend); };
          video.addEventListener('seeked', () => requestAnimationFrame(() =>
            requestAnimationFrame(reveal)), {once:true});
        }
        return;
      }
      const incoming = queued.player;
      const opacity = 1 - Number(incoming.style.opacity);
      queued = null;
      const rate = video.playbackRate;
      video.pause();
      video.muted = true;
      video.className = 'video-dissolve';
      video.setAttribute('aria-hidden', 'true');
      video.style.opacity = String(opacity);
      video.style.zIndex = '1';
      tail = video;
      incoming.className = '';
      incoming.style.opacity = '';
      incoming.removeAttribute('aria-hidden');
      incoming.defaultPlaybackRate = incoming.playbackRate = rate;
      incoming.muted = session.muted;
      incoming.volume = .05;
      playbackSegments.delete(video);
      playbackSegments.set(incoming, next);
      attach(video, 'removeEventListener');
      selectPlayer(incoming);
      attach(incoming, 'addEventListener');
      ramp = Math.min(.055 * rate, (next.end - next.at) / 4);
      fadeTail(opacity, blend);
      incoming.play().catch(error => {
        // Some browsers permit sound only on the original clicked element.
        if (error.name !== 'NotAllowedError' || activePreview !== session ||
            session.video !== incoming || playbackSegments.get(incoming) !== next) return;
        reset();
        incoming.muted = true;
        session.blocked();
        incoming.play().catch(() => {});
      });
    };
    const tick = () => {
      if (activePreview !== session) return;
      const video = session.video;
      const limit = playbackSegments.get(video);
      if (!limit || video.paused || video.seeking || session.timeline.dragging) return;
      const next = nextOf(limit);
      const speed = video.playbackRate;
      const remaining = (limit.end - video.currentTime) / speed;
      if (ramp) {
        const gain = Math.max(.05, Math.min(1, (video.currentTime - limit.at) / ramp));
        video.volume = gain;
        if (gain >= 1) ramp = 0;
      }
      if (next) {
        const gap = next.at - limit.end;
        if (gap >= .001 && !queued && !tail && remaining < 1.6) prime(video, next);
        const player = queued?.player;
        const ready = queued?.pick === next && player.readyState >= 2 && !player.seeking
          && !player.error && Math.abs(player.currentTime - next.at) < .06;
        const blend = gap > .08 && !reduced.matches
          ? Math.min(.18, (limit.end - limit.at) / speed / 4, (next.end - next.at) / speed / 4) : 0;
        if (ready && blend && remaining < blend) {
          const progress = Math.max(0, 1 - Math.max(0, remaining) / blend);
          player.style.opacity = String(.5 * (1 - Math.cos(progress * Math.PI / 2)));
        } else if (player && player.style.opacity !== '0') {
          player.style.opacity = '0';
        }
        if (gap >= .001 && remaining < .055) video.volume = Math.max(.05, remaining / .055);
        if (remaining <= 0) move(video, next, ready, blend);
      } else if (remaining <= 0) {
        video.pause();
        video.muted = session.muted;
        if (video.currentTime > limit.end + .02) video.currentTime = limit.end;
      }
    };
    const schedule = () => {
      const video = session.video;
      if (clock === undefined && !video.paused && playbackSegments.has(video)) {
        clock = requestAnimationFrame(() => {
          clock = undefined;
          tick();
          if (activePreview === session) schedule();
        });
      }
    };
    const start = event => {
      const video = session.video;
      if (event.target !== video || video.paused) return;
      const limit = playbackSegments.get(video);
      if (limit && video.readyState >= 1 && !video.seeking &&
          (video.currentTime < limit.at - .02 || video.currentTime >= limit.end - .02)) {
        cueSegment(video, session.sequence?.[0] || limit);
      }
      schedule();
    };
    const paused = event => {
      if (event.target === session.video && session.video.paused) reset();
    };
    const changed = () => { reset(); schedule(); };
    const attach = (video, method) => {
      video[method]('play', start);
      video[method]('pause', paused);
      video[method]('timeupdate', tick);
      video[method]('error', paused);
      video[method]('reviewsegmentchange', changed);
    };
    attach(session.video, 'addEventListener');
    session.dispose = () => {
      attach(session.video, 'removeEventListener');
      reset();
    };
  }


  function seekPreview(item, preview, timeline, at, resume = true) {
    timeline.updatePosition(at);
    if (!dialog.open) return openPlayer(item, preview, timeline, {at});
    const {video} = activePreview;
    video.muted = activePreview.muted;
    // An explicit seek always leaves the excerpt, even inside its boundaries.
    activePreview.sequence = undefined;
    playbackSegments.delete(video);
    video.currentTime = Math.max(0, Math.min(at, item.analysis.duration - .02));
    video.dispatchEvent(new Event('reviewsegmentchange'));
    activePreview.captionSync?.();
    if (resume && video.paused) video.play().catch(() => {});
  }

  function playSegment(item, preview, timeline, segment, sequence) {
    if (!dialog.open) return openPlayer(item, preview, timeline, {at: segment.at, segment, sequence});
    const {video} = activePreview;
    video.pause();
    video.muted = activePreview.muted;
    activePreview.sequence = sequence;
    video.defaultPlaybackRate = 1;
    video.playbackRate = 1;
    cueSegment(video, segment);
    video.play().catch(() => {});
  }

  // Both decoders use source time. Keep captions in a separate layer so the
  // outgoing, muted dissolve never owns the text, including during seeks.
  function addCaptions(item, session, stage, controls) {
    const lines = session.preview.cues.filter(c => c.kind === 'speech').sort((a,b)=>a.at-b.at);
    if (!lines.length) return;
    const layer = node('div','video-caption');
    layer.hidden = true;
    const text = node('span');
    layer.append(text);
    stage.append(layer);
    const imported = hasSubtitles(item);
    const toggle = button(imported ? '字幕' : '自动字幕', () => {
      captionsOn = !captionsOn;
      show();
      sync();
    }, 'video-cc');
    function show() {
      toggle.setAttribute('aria-pressed', String(captionsOn));
      toggle.title = (captionsOn ? '关闭' : '显示') + (imported ? '导入字幕' : '自动字幕，转写可能有误') +
        '。仅供预览，不写进导出视频。';
    }
    controls.append(toggle);
    show();
    const ends = [];
    for (const c of lines) ends.push(Math.max(ends[ends.length-1] || 0,c.end));
    let frame;
    function paint() {
      const video = session.video;
      const t = video.currentTime;
      const limit = playbackSegments.get(video);
      let value = '';
      if (captionsOn && !video.ended && (!limit || (t >= limit.at && t < limit.end))) {
        // Prefix maximums also handle overlapping or nested SRT/VTT cues.
        let lo=0, hi=lines.length;
        while (lo<hi) {
          const mid = (lo+hi)>>>1;
          if (ends[mid]<=t) lo=mid+1;
          else hi=mid;
        }
        for (let i=lo; i<lines.length && lines[i].at<=t; i++) {
          if (lines[i].end>t) value += (value ? '\n' : '') + lines[i].text;
        }
      }
      if (text.textContent!==value) {
        text.textContent=value;
        layer.hidden=!value;
        layer.classList.toggle('is-long',value.length>54);
      }
    }
    function sync() {
      paint();
      if (frame===undefined && captionsOn && !session.video.paused && !session.video.ended)
        frame=requestAnimationFrame(() => {
          frame=undefined;
          if (activePreview===session) sync();
        });
    }
    session.captionSync=sync;
    session.clearCaptions=()=>{ cancelAnimationFrame(frame); session.captionSync=undefined; };
  }

  // When opening an older desk directly, warm only visible covers, one at a time.
  // Request a single byte. The server coalesces this with an actual play request.
  const prepared = new Set(), nearby = new Map();
  let warming=false, warmTimer;
  function queueWarm(){
    clearTimeout(warmTimer);
    if (!warming && !dialog.open && !document.hidden && nearby.size) warmTimer=setTimeout(warmOne,900);
  }
  async function warmOne(){
    if(warming || document.hidden || dialog.open || state?.preparation?.active)return;
    for(const [element,url] of nearby){
      nearby.delete(element);
      if(!element.isConnected || prepared.has(url))continue;
      const bounds=element.getBoundingClientRect();
      if(bounds.bottom<0 || bounds.top>innerHeight)continue;
      warming=true;
      try{
        const response=await fetch(url,{cache:'no-store',headers:{Range:'bytes=0-0'},priority:'low'});
        if(response.status===206){await response.arrayBuffer();prepared.add(url)}
        else await response.body?.cancel();
      }catch{/* Opening the card remains the explicit retry. */}
      finally{warming=false;queueWarm()}
      break;
    }
  }
  const visibleCovers=typeof IntersectionObserver==='function' && new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.target.isConnected)visibleCovers.unobserve(entry.target);
      if(entry.isIntersecting && entry.target.isConnected)nearby.set(entry.target,entry.target.dataset.playback);
      else nearby.delete(entry.target);
    }
    queueWarm();
  });
  dialog.addEventListener('close',queueWarm);
  document.addEventListener('visibilitychange',queueWarm);

  // Use a decoded frame already on the card, even when the browser's connection
  // pool is full of thumbnail requests. A play event is not proof of a visible frame.
  function startupFrame(item, preview, timeline, stage, video, at) {
    const images=Array.from(timeline.querySelectorAll('.video-frame img'))
      .filter(img=>img.naturalWidth)
      .sort((a,b)=>Math.abs(Number(a.parentNode.dataset.at)-at)-Math.abs(Number(b.parentNode.dataset.at)-at));
    const source=images[0] || preview.coverImage;
    const still=node('canvas','video-start-image');
    still.setAttribute('aria-hidden','true');
    if(source?.naturalWidth){
      still.width=source.naturalWidth;
      still.height=source.naturalHeight;
      const ctx=still.getContext('2d');
      if(ctx){ctx.drawImage(source,0,0);stage.append(still)}
    }else if(source)video.poster=source.src;
    const note=node('span','video-start-note','正在加载视频…');
    note.setAttribute('role','status');
    stage.append(note);
    stage.setAttribute('aria-busy','true');
    const timer=setTimeout(()=>{
      note.textContent='正在读取视频，请稍候…';
    },1800);
    function clear(){
      clearTimeout(timer);
      note.remove();
      still.remove();
      stage.removeAttribute('aria-busy');
      for(const name of ['playing','loadeddata','seeked'])video.removeEventListener(name,ready);
    }
    function ready(){
      if(video.readyState<2 || video.seeking)return;
      prepared.add(asset(item,'play.mp4'));
      clear();
    }
    for(const name of ['playing','loadeddata','seeked'])video.addEventListener(name,ready);
    return clear;
  }

  // Media events can stop entirely when a decoder hangs. Observe the clock
  // independently and allow just one automatic reload per open player.
  function watchPlayback(session, onStall) {
    let last, frames, since, previous, retried=false, pending=false, deadline, resumeAt;
    function reset() { last=frames=since=previous=undefined; }
    const poll=setInterval(()=>{
      const v=session.video;
      if (activePreview!==session || document.hidden || session.timeline.dragging ||
          playbackSegments.has(v) || v.paused || v.ended || v.error) {
        pending=false;
        return reset();
      }
      const now=performance.now();
      if (pending && now>=deadline) {
        pending=false;
        reset();
        return onStall(false,resumeAt);
      }
      if (v.seeking || v.readyState<1) return reset();
      const t=v.currentTime;
      // The audio clock can still advance when the picture freezes.
      const q=v.getVideoPlaybackQuality?.();
      const shown=q && q.totalVideoFrames-q.droppedVideoFrames;
      const advanced=Math.abs(t-last)>.01 && (!frames || shown!==frames);
      if (v!==previous || last===undefined || advanced) {
        if (v===previous && advanced) pending=false;
        previous=v; last=t; frames=shown; since=now;
        return;
      }
      if (pending || now-since<1500) return;
      resumeAt=last;
      reset();
      if (!retried) {
        retried=pending=true;
        deadline=now+5000;
        onStall(true,resumeAt);
      } else onStall(false,resumeAt);
    },250);
    return ()=>clearInterval(poll);
  }

  function openPlayer(item, preview, timeline, options) {
    releaseDialog();
    stopPreview();
    let video = node('video');
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = !item.analysis.has_audio || mutePreference;
    if (options.segment) playbackSegments.set(video, options.segment);
    const session = activePreview = {preview, video, timeline, muted: video.muted, sequence: options.sequence};
    timeline.updatePosition(options.at);
    const selectSegment = () => {
      const segment = playbackSegments.get(video);
      timeline.selectSegment(segment);
      if (segment) timeline.updatePosition(segment.at);
    };
    const follow = () => {
      if (!timeline.dragging && !video.seeking) timeline.updatePosition(video.currentTime);
    };
    const placeholder = node('div','video-lane-space');
    placeholder.style.height=timeline.offsetHeight+'px';
    timeline.before(placeholder);
    const content = node('div', 'video-expanded');
    const error = node('span', 'video-preview-error');
    error.setAttribute('role', 'status');
    const failed = () => {
      if (!video.isConnected || !video.getAttribute('src')) return;
      const note=stage.querySelector('.video-start-note');
      if(note)note.hidden=true;
      stage.removeAttribute('aria-busy');
      error.replaceChildren('预览加载失败。',button('重新加载',()=>{
        dialog.close();
        releaseDialog();
        openPlayer(item,preview,timeline,options);
      }));
    };
    session.blocked = () => {
      session.muted = true;
      error.textContent = '浏览器限制了有声播放，点扬声器开启声音。';
    };
    const controls = node('div', 'video-segment-controls');
    const toggle = button('', () => {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    }, 'video-play-toggle');
    const mute = button('', () => {
      error.textContent = '';
      mutePreference = session.muted = video.muted = !video.muted;
    }, 'video-mute');
    mute.disabled = !item.analysis.has_audio;
    const speed = node('select', 'video-speed');
    speed.setAttribute('aria-label', '非精选片段播放倍速');
    for (const value of [2,4,8]) {
      const option=node('option','', '非精选 '+value+'×');
      option.value=value; speed.append(option);
    }
    const four = speed.querySelector('option[value="4"]');
    const {picks, cues} = preview;
    const mode = node('span', 'video-mode');
    const progress = node('span', 'video-progress');
    const chooseMode = node('select','video-play-mode');
    chooseMode.setAttribute('aria-label','播放方式');
    const choice = (key,label) => {
      const opt=node('option','',label);
      opt.value=key;chooseMode.append(opt);
      return opt;
    };
    chooseMode.dataset.tip='智能速览会原速播放精选片段，其余内容加速播放。';
    choice('skim','智能速览');
    choice('full','原速播放');
    const only=choice('only','精选连播');
    const single=choice('single','当前片段');
    single.disabled=single.hidden=true;
    session.smart=true;
    // A segment decoder never inherits an accelerated source rate.
    chooseMode.onchange=()=>{
      if (chooseMode.value==='only' && picks.length) {
        playSegment(item,preview,timeline,picks[0],picks);
        return;
      }
      session.smart=chooseMode.value==='skim';
      seekPreview(item,preview,timeline,video.ended?0:video.currentTime,true);
    };
    const stage = node('div', 'video-stage');
    const badge=node('span','skim-badge');
    stage.append(video,badge);
    let clearStartup=startupFrame(item,preview,timeline,stage,video,options.segment?.at ?? options.at ?? 0);
    stage.onclick=event=>{ if (event.target===session.video) toggle.click(); };
    controls.append(toggle,mute,chooseMode,speed);
    addCaptions(item,session,stage,controls);
    const actions = node('div', 'video-play-actions');
    controls.append(progress, actions);
    const editor = canAnalyze(item)
      ? addExcerptEditor(item, preview, timeline, session, actions) : null;
    let plan, step=0, clock, lastSmartPosition, lastBadge='';
    const rebuild=()=>{
      const rate=skimRate(item);
      speed.value=rate;
      four.textContent=rate===quickRate?'非精选 4×':'自动降至 4×';
      plan=skimPlan(item,picks,rate);
      step=0;
      lastSmartPosition=undefined;
      speed.title=(rate===quickRate?'':'这条视频在 8× 播放时卡顿，已自动降速。可重新选择 8×。')+
        '精选按原速播放，其余部分按所选倍速播放。整条速览约 '+time(Math.ceil(plan.seconds))+'。';
    };
    // Ignore startup, explicit seeks and momentary readyState changes.
    // Some decoders stop advancing even with a full local buffer.
    let waitingSince, stillSince, lastTime;
    function fallingBehind(t,rate) {
      const now=performance.now();
      const watching=rate===8 && video.playbackRate===8 && t>0 &&
        !video.paused && !video.ended && !video.seeking && !timeline.dragging &&
        !document.hidden && !video.error;
      if (!watching || video.readyState>=3) waitingSince=undefined;
      else waitingSince ??= now;
      if (!watching || t!==lastTime) stillSince=undefined;
      else stillSince ??= now;
      lastTime=t;
      return (waitingSince!==undefined && now-waitingSince>=50) ||
             (stillSince!==undefined && now-stillSince>=250);
    }
    const tick=()=>{
      if (activePreview!==session) return;
      const segment=playbackSegments.get(video);
      const smart=session.smart && !segment;
      let t=video.currentTime;
      const advancing=smart && video.readyState>0 && !video.paused && !video.seeking && !timeline.dragging;
      if (smart) {
        while (step && plan.spans[step].at>t) --step;
        while (step+1<plan.spans.length && plan.spans[step].end<=t) {
          const previous=plan.spans[step++];
          const next=plan.spans[step];
          // A coarse media clock at 8× can jump past a highlight before the
          // browser reports its start. Recover the start only during playback.
          if (advancing && previous.rate>1 && next.rate===1 &&
              lastSmartPosition<next.at && t-next.at>.24) {
            video.playbackRate=1;
            video.currentTime=t=next.at;
            break;
          }
        }
      }
      lastSmartPosition=advancing?t:undefined;
      const span=smart && plan.spans[step];
      const rate=span?.rate || 1;
      if (fallingBehind(t,rate)) {
        slowSkims.add(item);
        session.refreshPlan();
        return;
      }
      if (video.playbackRate!==rate) video.playbackRate=rate;
      const label=span ? rate+'× · '+span.label : '';
      if (lastBadge!==label) {badge.textContent=lastBadge=label;}
      if (smart && !timeline.dragging && !video.seeking && !video.paused) timeline.updatePosition(t);
      if (smart && !video.paused && !video.ended && clock===undefined) {
        // WebKit can throttle animation frames while its media clock advances.
        clock=setTimeout(()=>{clock=undefined;tick();}, 35);
      }
    };
    rebuild();
    session.refreshPlan=()=>{rebuild();skimMeters.get(item)?.();sync();};
    speed.onchange=()=>{
      slowSkims.delete(item);
      quickRate=Number(speed.value);
      for (const [source,refresh] of skimMeters) if (source!==item) refresh();
      session.refreshPlan();
    };
    const phases = node('div', 'video-phase-actions');
    phases.setAttribute('role', 'group');
    phases.setAttribute('aria-label', '高光关键画面');
    let previousPhaseKey;
    const sync = event => {
      // WebKit can accept a new start time before it reports a seek. An
      // explicit jump across picks must never trigger missed-pick recovery.
      if (event?.type === 'reviewsegmentchange' || event?.type === 'seeking' || event?.type === 'seeked') {
        lastSmartPosition = undefined;
      }
      session.captionSync?.();
      const {highlight} = preview;
      const segment = playbackSegments.get(video);
      setIcon(toggle, video.paused ? 'play' : 'pause');
      toggle.title = video.paused ? '播放' : '暂停';
      toggle.setAttribute('aria-label', toggle.title);
      setIcon(mute, video.muted ? 'muted' : 'volume');
      mute.title = mute.disabled ? '没有音轨' : video.muted ? '开启声音' : '静音';
      mute.setAttribute('aria-label', mute.title);
      tick();
      speed.hidden=!session.smart || !!segment;
      only.disabled=!picks.length;
      chooseMode.value=segment?(session.sequence?'only':'single'):(session.smart?'skim':'full');
      const index = picks.indexOf(segment);
      const sequence = activePreview?.sequence && index >= 0;
      mode.textContent = sequence ? '精选连播 · ' + (index + 1) + '/' + picks.length
        : !segment ? session.smart?'速览约 '+time(Math.ceil(plan.seconds)):'原速播放' : segment.draft?'预览选段':cues.includes(segment)?cueLabel(item,segment):index>=0?'精选片段'
          : segment === highlight ? '高光时刻' : '快速预览';
      const total = sequence ? lengthOf(picks) : segment ? segment.end - segment.at : item.analysis.duration;
      const elapsed = (sequence ? lengthOf(picks.slice(0, index)) : 0) + video.currentTime - (segment?.at || 0);
      progress.textContent=time(Math.round(Math.max(0,Math.min(total,elapsed))))+' / '+time(Math.round(total));
      editor?.select(index, segment);
      const phaseKey = segment && [segment.at, segment.end, segment === highlight, index, !!sequence].join('/');
      if (phaseKey !== previousPhaseKey) {
        previousPhaseKey = phaseKey;
        phases.replaceChildren();
        const showsPhases = highlight && segment && segment.at <= highlight.at && segment.end >= highlight.end &&
          (index >= 0 || segment === highlight);
        // Keep the centered dialog at the same height when only one pick has phase buttons.
        const reserve = sequence && highlight && picks.some(p => p.at <= highlight.at && p.end >= highlight.end);
        const frames = showsPhases || reserve ? highlight.phases : [];
        phases.style.visibility = showsPhases ? '' : 'hidden';
        for (const frame of frames || []) {
          phases.append(button(detailedTime(frame.at) + ' ' + frame.label, () => {
            if (video.readyState < 1) return;
            video.currentTime = frame.at;
            timeline.updatePosition(frame.at);
            video.play().catch(() => {});
          }, 'video-phase'));
        }
      }
    };
    const events = ['timeupdate', 'play', 'pause', 'ended', 'seeking', 'seeked', 'volumechange', 'ratechange', 'reviewsegmentchange'];
    const listen = method => {
      video[method]('reviewsegmentchange', selectSegment);
      video[method]('timeupdate', follow);
      video[method]('error', failed);
      for (const name of events) video[method](name, sync);
    };
    listen('addEventListener');
    installSequence(item, session, incoming => {
      listen('removeEventListener');
      session.video = video = incoming;
      listen('addEventListener');
      selectSegment();
      sync();
    });
    function resumeHere(at) {
      error.replaceChildren();
      clearStartup();
      clearStartup=startupFrame(item,preview,timeline,stage,video,at);
      stage.querySelector('.video-start-note').textContent='正在恢复播放…';
      const player=video;
      player.load();
      player.currentTime=at;
      player.play().catch(reason=>{
        if (activePreview!==session || video!==player || reason.name==='AbortError' || player.error) return;
        if (reason.name==='NotAllowedError') error.textContent='请点播放继续。';
        else failed();
      });
    }
    const stopWatching=watchPlayback(session,(recover,at)=>{
      if (recover) {
        if (session.smart && video.playbackRate===8) {
          slowSkims.add(item);
          session.refreshPlan();
        }
        return resumeHere(at);
      }
      video.pause();
      const note=stage.querySelector('.video-start-note');
      if (note) note.hidden=true;
      stage.removeAttribute('aria-busy');
      error.replaceChildren('视频播放停住了。',button('从这里重试',()=>resumeHere(at)));
    });
    content.append(stage, error, controls, timeline, phases);
    sync();
    openDialog(item.visual_review?.event || preview.name, content, () => {
      stopWatching();
      clearTimeout(clock);
      listen('removeEventListener');
      clearStartup();
      session.clearCaptions?.();
      placeholder.replaceWith(timeline);
      if (activePreview?.video === video) stopPreview();
      else video.pause();
      editor?.release();
    });
    dialog.querySelector('header strong').after(mode);
    timeline.selectSegment(options.segment);
    // Set the initial playback position and call play inside the initiating click.
    // Waiting for an asynchronous seek first can lose the browser's sound permission.
    video.src = asset(item, 'play.mp4');
    const startAt=options.segment?.at ?? options.at ?? 0;
    if(startAt>0)video.currentTime=startAt;
    session.captionSync?.();
    const initial = video;
    video.play().catch(reason => {
      if (reason.name !== 'NotAllowedError' || activePreview !== session || video !== initial) return;
      video.muted = true;
      session.blocked();
      video.play().catch(() => {});
    });
  }


  // The envelope is display-only. Every selection refers to the original
  // video clock, including when the source is silent or has no transcript.
  function addSoundTrack(item, preview, timeline, session, toolbar, mark, edit, report) {
    const {duration, has_audio: audio} = item.analysis;
    const {picks} = preview;
    const cues = preview.cues.filter(c => c.kind === 'speech' || c.kind === 'ambient');
    const axis = timeline.querySelector('.video-axis');
    const block = node('section', 'video-wave');
    const info = node('span', 'video-wave-info', audio ? '正在读取波形…' : '没有音轨，仍可拖选画面');
    const surface = node('div', 'video-wave-surface');
    surface.dataset.status = audio ? 'loading' : 'no_audio';
    surface.setAttribute('role','group');
    surface.tabIndex = 0;
    surface.setAttribute('aria-label','点击定位，拖选画面和原声。按回车键输入起止时间。');
    surface.setAttribute('aria-keyshortcuts','Enter');
    const shade = node('div', 'video-wave-picks');
    const draftBand = node('div', 'video-wave-draft');
    const svg = name => document.createElementNS('http://www.w3.org/2000/svg', name);
    const graph = svg('svg');
    graph.setAttribute('preserveAspectRatio', 'none');
    graph.setAttribute('aria-hidden', 'true');
    surface.append(shade, graph, draftBand);
    // The waveform is the bottom edge of the filmstrip. Both sit under one
    // playhead and one pair of handles, sharing the exact same x coordinates.
    axis.querySelector('.video-film').after(surface);
    axis.classList.add('is-unified');
    const bar = node('div', 'video-wave-bar');
    const guide = node('span', 'video-wave-guide');
    guide.append(info,node('span','',audio ? '拖动波形可选取画面和原声' : '拖动胶片下方的色带可选取画面'));
    const fields = node('div', 'video-wave-fields');
    const field = label => {
      const wrap = node('label', '', label);
      const input = node('input');
      input.type = 'number';
      input.setAttribute('aria-label', label + '时间（秒）');
      input.min = '0';
      input.max = String(duration);
      input.step = '0.1';
      input.inputMode = 'decimal';
      wrap.append(input, '秒');
      fields.append(wrap);
      return input;
    };
    const start = field('起点'), end = field('终点');
    const summary = node('span', 'video-wave-summary');
    fields.append(summary);
    let selection, chosenCue, selected, pointer, lock = false, stale = false;
    let activeCue, lastSegment, lastRanges;
    const place = (el, a, b) => {
      el.style.left = (a / duration * 100) + '%';
      el.style.width = ((b - a) / duration * 100) + '%';
    };
    function paintRanges() {
      const signature = picks.map(p => [p.id, p.at, p.end, selected === p].join('/')).join('|');
      if (signature === lastRanges) return;
      lastRanges = signature;
      shade.replaceChildren();
      for (const pick of picks) {
        const range = node('span', selected === pick ? 'is-selected' : '');
        range.dataset.origin = timeline.rangeFor(pick).dataset.origin;
        place(range, pick.at, pick.end);
        shade.append(range);
        for (const line of timeline.voiceLines(pick)) {
          const signal = node('span','video-wave-line');
          place(signal,line.at,line.end);
          shade.append(signal);
        }
      }
    }
    function drawEnvelope(result) {
      if (stale) return;
      surface.dataset.status = result.status;
      if (result.status !== 'ready' || !result.peaks?.length) {
        info.textContent = result.status === 'silent' ? '音轨接近静音' : '暂时读不到波形，仍可选段';
        return;
      }
      const peaks = result.peaks;
      const bars = Math.min(640, peaks.length);
      const path = svg('path');
      const lines = [];
      for (let i = 0; i < bars; i++) {
        let amplitude = 0;
        for (let j = Math.floor(i * peaks.length / bars); j < Math.floor((i+1) * peaks.length / bars); j++)
          amplitude = Math.max(amplitude, peaks[j]);
        const h = Math.max(1, Math.round(amplitude * 29));
        lines.push('M' + (i*3+1.5) + ' ' + (30-h) + 'v' + (2*h));
      }
      graph.setAttribute('viewBox', '0 0 ' + (3 * bars) + ' 60');
      graph.setAttribute('class','video-wave-chart');
      path.setAttribute('d', lines.join(''));
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '2');
      graph.append(path);
      info.textContent = '';
    }
    let requested=false;
    function load() {
      if (!audio || requested) return;
      requested=true;
      fetch(base + 'video-waveform/' + item.id + '/' + item.sha256, {cache:'no-store'})
        .then(r => r.ok ? r.json() : {status:'failed'}).then(drawEnvelope)
        .catch(() => drawEnvelope({status:'failed'}));
    }
    timeline.removePick = id => { if (!lock && !pointer) edit({op:'remove',pick:id}); };
    const undo = button('撤销', () => edit({op:'restore'}), 'video-undo-edit');
    session.undo=undo;
    toolbar.append(undo);
    const cancel = button('取消', () => {
      session.video.pause();
      clear();
      seekPreview(item, preview, timeline, session.video.currentTime, false);
    }, 'video-wave-cancel');
    const previewBtn = button('预览这段', () => {
      if (valid(selection)) playSegment(item, preview, timeline, {...selection, draft:true});
    }, 'video-wave-preview');
    const add = button('加入精选', () => {
      if (lock || pointer || !valid(selection)) return;
      const action = {op:'add', at:selection.at, end:selection.end};
      if (chosenCue && item.context?.key && selection.at <= chosenCue.at && selection.end >= chosenCue.end) {
        action.cue = chosenCue.id;
        action.context_key = item.context.key;
      }
      edit(action);
    }, 'video-add-pick');
    add.title = '保存当前选段，重叠区间将自动合并';
    bar.append(guide, fields, cancel, previewBtn, add);
    block.append(bar);
    axis.after(block);
    const round = value => Math.min(duration, Math.max(0, Math.round(value * 10) / 10));
    const valid = p => inBounds(p, duration) && p.end - p.at + 1e-8 >= Math.min(duration, .2);
    function refresh() {
      const range = selection;
      const ok = valid(range);
      const conflicts = ok ? picks.filter(p => range.at < p.end && range.end > p.at) : [];
      const covered = conflicts.some(p => p.at <= range.at && p.end >= range.end);
      // Keep just one add action visible. A draft never saves until confirmed.
      guide.hidden = mark.hidden = !!range;
      fields.hidden = cancel.hidden = previewBtn.hidden = add.hidden = !range;
      draftBand.hidden = !ok;
      if (ok) place(draftBand, range.at, range.end);
      summary.textContent = !ok ? '至少选择 0.2 秒，请核对起止时间' :
        covered ? '已在精选中' : secondsText(range.end - range.at) +
          (conflicts.length ? ' · 将合并 ' + conflicts.length + ' 段' : '');
      summary.classList.toggle('has-conflict', !ok || conflicts.length > 0);
      add.disabled = lock || !ok || covered;
      cancel.disabled = lock;
      start.disabled = end.disabled = lock;
      previewBtn.disabled = lock || !ok;
      const undoOp = item.discovery?.undo?.op;
      undo.hidden = !undoOp || !!range;
      undo.textContent = undoOp === 'remove' ? '撤销移除' : '撤销添加';
      undo.disabled = lock;
      paintRanges();
    }
    function clear() {
      selection = chosenCue = undefined;
      activeCue?.removeAttribute('aria-current');
      activeCue = undefined;
      refresh();
    }
    function choose(a, b, cue) {
      selection = {at:a, end:b};
      chosenCue = cue;
      start.value = String(+a.toFixed(3));
      end.value = String(+b.toFixed(3));
      refresh();
    }
    function begin(a, b, cue) {
      if (lock) return;
      session.video.pause();
      seekPreview(item, preview, timeline, a, false);
      report('');
      choose(a, b, cue);
    }
    surface.onkeydown = event => {
      if (folderLocked() || event.key !== 'Enter' || lock || pointer || timeline.dragging) return;
      event.preventDefault();
      if (!selection) {
        const at = Math.max(0, Math.min(round(session.video.currentTime - 3), duration - 6));
        begin(at, Math.min(duration, round(at + 6)));
      }
      start.focus();
    };
    for (const input of [start, end]) {
      input.oninput = () => {
        if (!selection || lock) return;
        selection = {at:start.valueAsNumber, end:end.valueAsNumber};
        refresh();
        if (!valid(selection)) return;
        session.video.pause();
        const t = input === end ? Math.max(selection.at, selection.end - .04) : selection.at;
        seekPreview(item, preview, timeline, t, false);
      };
    }
    // Dragging from right to left works too. A click is a source seek,
    // and never creates a pick or changes the previous checkboxes.
    const atPointer = evt => {
      const rect = surface.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (evt.clientX - rect.left) / Math.max(1, rect.width)));
      return ratio === 1 ? duration : round(ratio * duration);
    };
    surface.onpointerdown = e => {
      if (lock || pointer || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      pointer = {id:e.pointerId, x:e.clientX, at:atPointer(e)};
      session.video.pause();
      surface.setPointerCapture(e.pointerId);
    };
    function dragRange(t) {
      let a = Math.min(pointer.at, t), b = Math.max(pointer.at, t);
      if (b-a < .2) {
        a = Math.max(0, Math.min(a, duration-.2));
        b = Math.min(duration, +(a+.2).toFixed(6));
      }
      return [a, b];
    }
    surface.onpointermove = e => {
      if (folderLocked() || pointer?.id !== e.pointerId || lock) return;
      if (!pointer.drag && Math.abs(e.clientX-pointer.x) < 3) return;
      pointer.drag = true;
      const t = atPointer(e);
      const [a,b] = dragRange(t);
      if (!timeline.dragging) {
        timeline.dragging = true;
        clear();
        begin(a, b);
      } else choose(a,b);
      timeline.updatePosition(t);
      if (session.video.readyState) session.video.currentTime = Math.max(0, Math.min(t,duration-.02));
    };
    surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = e => {
      if (pointer?.id !== e.pointerId) return;
      const prev = pointer;
      const range = prev.drag && dragRange(atPointer(e));
      pointer = null;
      timeline.dragging = false;
      if (e.type !== 'pointerup') {
        if (prev.drag) clear();
        return;
      }
      if (range && !folderLocked()) begin(...range);
      else {
        clear();
        seekPreview(item, preview, timeline, prev.at);
      }
    };
    // Only mount one page of lines, even for hour-long recordings.
    const speech = cues.filter(c => c.kind === 'speech');
    const ambient = cues.filter(c => c.kind === 'ambient');
    const cueNodes = new Map();
    let advice;
    const transcript = node('details','video-transcript');
    const search = node('input','video-transcript-search');
    const list = node('div','video-transcript-list');
    const nav = node('div','video-transcript-nav');
    let page = 0, lastPickKey;
    const perPage = 40;
    const matching = () => {
      const needle = searchKey(search.value.trim());
      return needle ? speech.filter(c => searchKey(c.text).includes(needle)) : speech;
    };
    function addLine(cue) {
      const row = node('div','video-line');
      const chip = button('', () => {
        if (!lock) playSegment(item, preview, timeline, cue);
      },'video-wave-cue');
      chip.title = audio ? '回听原声并选中时间范围' : '回看字幕对应画面';
      chip.append(node('time','', '▶ '+time(cue.at)),node('span','',cue.text));
      const reason = advice.get(cue);
      if (reason) {
        row.classList.add('is-recommended');
        const coverage = picks.some(p => containsCue(p,cue)) ? '精选已覆盖' :
          picks.some(p => p.at < cue.end && p.end > cue.at) ? '精选仅覆盖一部分' : '尚未加入精选';
        chip.append(node('small','',coverage + ' · AI 建议 · ' + reason));
      }
      cueNodes.set(cue, chip);
      if (chosenCue === cue) {
        activeCue = chip;
        chip.setAttribute('aria-current','true');
      }
      const existing = picks.find(p => containsCue(p,cue));
      const overlap = picks.some(p => p.at < cue.end && p.end > cue.at);
      const take = button(existing ? '已选' : overlap ? '合并加入' : '加入精选', () => {
        if (lock) return;
        if (existing) {
          clear();
          seekPreview(item,preview,timeline,existing.at,true);
          return;
        }
        const range = cueBounds(cue,picks,duration);
        if (!valid(range)) {
          report('这段太短，请拖选至少 0.2 秒。',true);
          return;
        }
        edit({op:'add',...range, cue:cue.id,context_key:item.context.key});
      }, 'video-line-take');
      take.setAttribute('aria-pressed',String(!!existing));
      take.title = existing ? '定位到涵盖这句话的精选，可调整或移除整段' :
          overlap ? '与重叠的精选合并，保留原声和画面' : '加入这句话及相应画面';
      row.append(chip,take);
      return row;
    }
    function renderLines() {
      if (!speech.length) return;
      const filtered = matching();
      page = Math.min(page,Math.max(0,Math.ceil(filtered.length/perPage)-1));
      for (const cue of cueNodes.keys()) if (cue.kind === 'speech') cueNodes.delete(cue);
      const lines = filtered.slice(page*perPage,(page+1)*perPage);
      list.replaceChildren(...lines.map(addLine));
      if (!lines.length) list.append(node('p','muted','没有匹配的对白，试试其他词。'));
      nav.replaceChildren();
      if (filtered.length > perPage) {
        const back = button('上一页',()=>{page--;renderLines();list.scrollTop=0;});
        const next = button('下一页',()=>{page++;renderLines();list.scrollTop=0;});
        back.disabled = !page;
        next.disabled = (page+1)*perPage >= filtered.length;
        nav.append(back,node('span','',(page+1)+' / '+Math.ceil(filtered.length/perPage)),next);
      }
    }
    if (speech.length) {
      const controls = node('div','video-transcript-tools');
      search.type = 'search';
      search.placeholder = '搜索这条视频的对白';
      search.setAttribute('aria-label',search.placeholder);
      search.value = query && speech.some(c=>searchKey(c.text).includes(searchKey(query))) ? query : '';
      search.oninput = () => {page=0;renderLines();list.scrollTop=0;};
      controls.append(search,button('下载 SRT',()=>saveSubtitles(item,speech),'video-srt'));
      const name = hasSubtitles(item) ? '查找字幕' : '查找对白';
      transcript.append(node('summary','',name+' · '+speech.length+' 句'),controls,list,nav);
      transcript.open = !!search.value || speech.length <= 3;
      block.append(transcript);
    }
    const sounds = node('div','video-ambient-lines');
    if (ambient.length) {
      const extras = node('details','video-transcript');
      extras.append(node('summary','','环境声 · '+ambient.length),sounds);
      extras.open = ambient.length <= 4;
      block.append(extras);
    }
    function updateLines() {
      const key = picks.map(p=>[p.id,p.at,p.end].join('/')).join('|');
      if (key===lastPickKey) return;
      lastPickKey=key;
      advice=voiceAdvice(item, cues, picks);
      if (ambient.length) sounds.replaceChildren(...ambient.map(addLine));
      renderLines();
    }
    updateLines();
    refresh();
    return {
      clear,load,
      busy(value) { lock = value; transcript.inert = sounds.inert = value; refresh(); },
      sync(pick) { selected = pick; updateLines(); refresh(); },
      follow(segment) {
        if (lastSegment === segment) return;
        lastSegment = segment;
        if (segment?.draft) return;
        if (segment && cues.includes(segment)) {
          const {at,end} = cueBounds(segment, picks, duration);
          if (picks.some(p=>containsCue(p,segment))) clear();
          else choose(at,end,segment);
          if (segment.kind === 'speech') {
            if (!cueNodes.has(segment)) {
              search.value = '';
              page = Math.floor(speech.indexOf(segment) / perPage);
              renderLines();
            }
            transcript.open = true;
          }
          activeCue?.removeAttribute('aria-current');
          activeCue = cueNodes.get(segment);
          if (activeCue && segment.kind === 'ambient') activeCue.closest('details').open = true;
          activeCue?.setAttribute('aria-current','true');
          if (activeCue && segment.kind === 'speech') requestAnimationFrame(() => {
            if (activeCue?.isConnected) list.scrollTop = Math.max(0, activeCue.parentElement.offsetTop-list.clientHeight/3);
          });
        } else if (segment) clear();
      },
      dispose() {
        stale = true;
        delete timeline.removePick;
        surface.remove();
        axis.classList.remove('is-unified');
        block.remove();
        timeline.dragging = false;
      },
    };
  }

  // Keep the displayed intervals separate from the observation and its sampled frames.
  function addExcerptEditor(item, preview, timeline, session, actions) {
    const {picks} = preview;
    const {duration} = item.analysis;
    const identity = {id:item.id, key:item.segment_plan.key, sha256:item.sha256};
    const axis = timeline.querySelector('.video-axis');
    const band = node('div', 'video-trim');
    const toolbar = node('div', 'video-trim-note');
    const hint = node('span');
    const notice = node('div', 'video-export-note');
    notice.setAttribute('role', 'status');
    const reset = button('恢复推荐', () => {
      const pick = picks[index];
      const previous = {at:pick.at, end:pick.end};
      Object.assign(pick, {at:pick.original.at, end:pick.original.end});
      commit(pick, previous, true);
    });
    reset.title = '只恢复当前片段的推荐起止时间';
    const current = node('span','video-current-pick');
    toolbar.append(node('strong', '', '原片时间轴'), current, hint, reset);
    timeline.prepend(notice, toolbar);
    axis.append(band);
    const save = withIcon(button('立即另存', exportVideo, 'primary video-export'), 'save');
    const mark=button('＋ 记下这一刻',()=>{
      if (saving || drag || timeline.dragging) return;
      const range=rememberRange(item,preview,session.video.currentTime);
      if (!range) return report('这一刻已在精选中。');
      if (range.end-range.at<.2) return report('相邻片段之间不足 0.2 秒，可直接拖动片段边缘。');
      edit({op:'add',...range},true);
    },'primary video-remember');
    mark.dataset.tip='把当前时刻前后约 3 秒的画面和原声加入精选。';
    if (!state.mixed) toolbar.append(save);
    actions.append(mark);
    let index = picks.length ? 0 : -1;
    let drag;
    let changed = false;

    // Only the expanded editor owns these targets. The scrubber underneath
    // remains available in the gaps and everywhere on the collapsed card.
    const targets = [];
    // When the bar only fits a number, repeat its full tag near the timecode.
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (activePreview===session && !drag) paint();
    }) : null;
    resize?.observe(axis);
    function bindPicks() {
      for (const target of targets.splice(0)) target.remove();
      for (const pick of picks) {
        const target = button('', () => {
          if (saving || drag || activePreview !== session) return;
          wave.clear();
          seekPreview(item,preview,timeline,pick.at,true);
          index=picks.indexOf(pick);
          paint();
        }, 'video-edit-pick');
        timeline.bindRange(pick, target);
        targets.push(target);
      }
    }
    bindPicks();

    function busy(value) {
      saving = mark.disabled = value;
      for (const target of targets) target.disabled = value;
      for (const target of timeline.querySelectorAll('.video-row-remove')) target.disabled = value;
      dialog.querySelector('.video-close').disabled = reset.disabled = save.disabled = value;
      band.classList.toggle('busy', value);
      wave.busy(value);
    }
    function report(text, error = false) {
      notice.textContent = text;
      notice.classList.toggle('is-error', error);
    }
    async function exportVideo() {
      if (saving || drag) return;
      busy(true);
      report('正在本机保存 ' + picks.length + ' 段精选，共 ' + secondsText(lengthOf(picks)) + '…');
      try {
        const result = await saveCopy(item, picks);
        report('已保存至 ' + result.path + ' · 原片未改动' + (item.save_excerpts ? '。确认整理时，片段和副本未变就会沿用这份文件。' : ''));
      } catch (error) {
        report(error.message || '未能确认保存结果，请检查「精选片段」目录。', true);
      } finally {
        busy(false);
      }
    }

    async function commit(pick, previous, restore = false) {
      busy(true);
      report('');
      timeline.paint(pick);
      seekPreview(item, preview, timeline, pick.at, true);
      paint();
      try {
        state = await postVideo('trim', {...identity, pick:pick.id, at:pick.at, end:pick.end, reset:restore});
        const fresh = state.items.find(v => v.id === item.id);
        if (fresh) {item.discovery=fresh.discovery;item.moments=fresh.moments;}
        session.refreshPlan();
        changed = true;
      } catch (error) {
        Object.assign(pick, previous);
        timeline.paint(pick);
        session.video.pause();
        report('未能确认区间，请刷新核对。' + error.message, true);
      } finally {
        busy(false);
        paint();
      }
    }

    function limits(key) {
      const p = picks[index];
      const before = picks[index - 1], after = picks[index + 1];
      const minimum = Math.min(.2, p.original.end - p.original.at);
      return key === 'at'
        ? [before ? before.end : 0, p.end - minimum]
        : [p.at + minimum, after ? after.at : duration];
    }
    function change(pick, key, seconds) {
      const [min, max] = limits(key);
      pick[key] = Math.min(max, Math.max(min, Math.round(seconds * 10) / 10));
      timeline.paint(pick);
      paint();
    }
    function makeHandle(key) {
      const start = key === 'at';
      const handle = node('span', 'video-trim-handle video-trim-' + (start ? 'start' : 'end'));
      handle.tabIndex = 0;
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-label', start ? '精选开始时间' : '精选结束时间');
      handle.title = '拖动调整，或用左右方向键调整 0.1 秒';
      handle.onpointerdown = event => {
        if (folderLocked() || saving || drag || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        const pick = picks[index];
        drag = {id:event.pointerId, x:event.clientX, pick, previous:{at:pick.at, end:pick.end}};
        timeline.dragging = true;
        handle.focus({preventScroll:true});
        session.video.pause();
        handle.setPointerCapture(event.pointerId);
        handle.classList.add('dragging');
      };
      handle.onpointermove = event => {
        if (drag?.id !== event.pointerId) return;
        const shift = (event.clientX - drag.x) / axis.getBoundingClientRect().width * duration;
        change(drag.pick, key, drag.previous[key] + shift);
        const at = drag.pick[key];
        timeline.updatePosition(at);
        if (session.video.readyState) session.video.currentTime = Math.min(at, session.video.duration - .02);
      };
      handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        const {pick, previous} = drag;
        drag = null;
        timeline.dragging = false;
        handle.classList.remove('dragging');
        if (event.type === 'pointerup' && previous[key] !== pick[key]) {
          commit(pick, previous);
        } else {
          Object.assign(pick, previous);
          timeline.paint(pick);
          paint();
        }
      };
      handle.onkeydown = event => {
        if (folderLocked()) return;
        const step = {ArrowLeft:-1, ArrowRight:1, ArrowDown:-1, ArrowUp:1}[event.key];
        if (!step) return;
        event.preventDefault();
        if (saving || drag) return;
        const pick = picks[index];
        const previous = {at:pick.at, end:pick.end};
        change(pick, key, pick[key] + step / 10);
        if (previous[key] !== pick[key]) commit(pick, previous);
      };
      band.append(handle);
      return handle;
    }
    const handles = {at:makeHandle('at'), end:makeHandle('end')};
    function paint() {
      const pick = picks[index];
      wave.sync(pick);
      save.hidden = !picks.length;
      band.hidden = !pick;
      current.hidden = !pick;
      if (pick) {
        const range = timeline.rangeFor(pick);
        current.dataset.origin = band.dataset.origin = range.dataset.origin;
        current.textContent = range.dataset.label;
        current.classList.toggle('is-short',range.offsetWidth < (range.dataset.origin==='both'?95:66));
      }
      reset.textContent = pick?.manual ? '恢复初始区间' : '恢复推荐';
      reset.hidden = !pick || (pick.at === pick.original.at && pick.end === pick.original.end);
      save.title = '立即保存全部 ' + picks.length + ' 段精选，共 ' + secondsText(lengthOf(picks)) +
        '，保留原声，保存至「精选片段」，不改变另存勾选。' + (item.save_excerpts ? '确认整理时可沿用未改动的副本。' : '');
      targets.forEach((target, i) => target.setAttribute('aria-pressed', String(i === index)));
      if (!pick) {
        hint.textContent = picks.length ? '点彩色条选中片段，拖动两端调整' : '暂无精选，可在下方拖选时间范围';
        return;
      }
      band.style.left = pick.at / duration * 100 + '%';
      band.style.width = (pick.end - pick.at) / duration * 100 + '%';
      hint.textContent = detailedTime(pick.at) + ' – ' + detailedTime(pick.end) + ' · 拖两端调整';
      for (const [key, handle] of Object.entries(handles)) {
        const [min, max] = limits(key);
        handle.setAttribute('aria-valuemin', min);
        handle.setAttribute('aria-valuemax', max);
        handle.setAttribute('aria-valuenow', pick[key]);
        handle.setAttribute('aria-valuetext', detailedTime(pick[key]));
        handle.dataset.time = detailedTime(pick[key]);
      }
    }
    async function edit(action, instant=false) {
      if (saving || drag || session !== activePreview) return;
      const {video} = session;
      const cursor = video.currentTime;
      const resume=instant && !video.paused;
      const ids = new Set(picks.map(p => p.id));
      const queued = item.save_excerpts;
      video.pause();
      busy(true);
      report('');
      try {
        const response = await postVideo('edit', {...identity, ...action});
        const updated = response.items.find(v => v.id === item.id);
        if (!updated) throw new Error('未收到最新的精选列表，请刷新核对。');
        state = response;
        changed = true;
        item.discovery = updated.discovery;
        item.context = updated.context;
        item.moments=updated.moments;
        item.overview=updated.overview;
        item.save_excerpts = updated.save_excerpts;
        wave.clear();
        session.sequence = undefined;
        playbackSegments.delete(video);
        const plan = playbackPlan(item);
        // The player, playlist and editor all hold this same array. Keep the
        // video element mounted so editing never interrupts a source reload.
        picks.splice(0, picks.length, ...plan.picks);
        preview.rows = plan.rows;
        preview.highlight = plan.highlight;
        index = -1;
        timeline.redrawPicks();
        bindPicks();
        session.refreshPlan();
        const selected = picks.find(p => !ids.has(p.id));
        if (instant) {
          video.muted=session.muted;
          video.dispatchEvent(new Event('reviewsegmentchange'));
          if (resume) video.play().catch(()=>{});
        } else if (selected) {
          video.muted=session.muted;
          seekPreview(item,preview,timeline,selected.at,false);
        } else {
          seekPreview(item, preview, timeline, cursor, false);
        }
        const status = action.op === 'restore' ? '已撤销上一步' :
          action.op === 'remove' ? '已移除所选片段' :
          picks.length <= ids.size ? '已合并重叠区间' : '已加入精选';
        const queueNote = queued && !item.save_excerpts ? ' · 已取消另存勾选' :
          !queued && item.save_excerpts ? ' · 已恢复另存勾选' : '';
        report(status + ' · 共 ' + picks.length + ' 段' + (state.mixed?'':queueNote));
      } catch (error) {
        report(error.message || '未能确认更改，请刷新核对。', true);
      } finally {
        busy(false);
        paint();
      }
    }
    const wave = addSoundTrack(item, preview, timeline, session, toolbar, mark, edit, report);
    actions.append(session.undo);
    wave.load();
    paint();
    return {
      select(next, segment) {
        if (drag) return;
        wave.follow(segment);
        // A selected trim range must never limit normal source playback.
        if (!segment) {
          const t=session.video.currentTime;
          const hit=picks.findIndex(p=>p.at<=t && t<p.end);
          next=hit>=0?hit:index>=0 && index<picks.length?index:picks.length?0:-1;
        }
        if (index === next) return;
        index = next;
        paint();
      },
      release() {
        resize?.disconnect();
        wave.dispose();
        for (const target of targets) target.remove();
        band.remove();
        toolbar.remove();
        notice.remove();
        if (changed || drag) draw();
      },
    };
  }

  function playbackPlan(item) {
    const picks = currentPicks(item);
    const cues = cuesOf(item);
    const highlight = discoveryOf(item)?.owner_edited ? null : confirmedHighlight(item);
    // Only a complete match can replace the distinct highlight. Keep the
    // original ranges intact for playback, size estimates and annotations.
    const covered = highlight && picks.find(pick => pick.at <= highlight.at && pick.end >= highlight.end);
    const rows = highlight && !covered ? [...picks, highlight].sort((a,b) => a.at - b.at) : picks;
    return {picks, rows, cues, highlight, sample: representative(item)};
  }

  // One cover always opens the complete recording. The adjacent filmstrip,
  // ruler and moment links are entry points on that same source clock.
  function showMoments(item, media, preview, timeline, frames) {
    const {picks,cues,sample}=preview, {duration}=item.analysis;
    const lane=node('div','video-lane');
    const cover=node('div','video-preview');
    const start=button('',()=>openPlayer(item,preview,timeline,{at:0}),'video-preview-screen skim-start');
    start.dataset.tip='从头速览全片，精选片段原速播放，其余加速。';
    start.setAttribute('aria-label','智能速览 '+item.name);
    start.setAttribute('aria-haspopup','dialog');
    const arrow=node('span','video-preview-play');
    setIcon(arrow,'play');
    const image=node('img');
    image.alt='';
    image.loading='lazy';
    const pick=picks.find(p=>{
      const m=item.moments?.[p.id];
      return m?.file && p.at<=m.at && m.at<p.end && !['audio','manual'].includes(pickSource(p)[0]);
    });
    const moment=item.moments?.[pick?.id];
    const center=sample?(sample.at+sample.end)/2:duration/2;
    const nearest=frames.reduce((a,b)=>Math.abs(a.at-center)<Math.abs(b.at-center)?a:b);
    image.onload=()=>{
      if (image.naturalHeight) lane.style.setProperty('--video-preview-aspect',image.naturalWidth/image.naturalHeight);
    };
    image.onerror=()=>{image.onerror=null;image.src=asset(item,nearest.file);};
    image.src=asset(item,moment?.file || sample?.poster || nearest.file);
    preview.coverImage=image;
    if(item.check_playback && visibleCovers){
      start.dataset.playback=asset(item,'play.mp4');
      visibleCovers.observe(start);
    }
    start.append(image,arrow);
    cover.append(start);
    lane.append(cover,timeline);
    const bar=node('div','moment-bar');
    const estimate=node('span','skim-estimate');
    function refresh(){
      const plan=skimPlan(item,picks,skimRate(item));
      const parts=['原片 '+time(Math.round(duration))];
      if (duration-plan.seconds>1) parts.push('智能速览约 '+time(Math.ceil(plan.seconds)));
      estimate.textContent=parts.join(' · ');
    }
    refresh();
    skimMeters.set(item,refresh);
    bar.append(estimate);
    for (const p of picks) {
      const label=momentTitle(item,p);
      const shot=button('',()=>openPlayer(item,preview,timeline,{at:p.at}),'moment-shot');
      shot.dataset.origin=pickSource(p)[0];
      shot.title='从 '+detailedTime(p.at)+' 继续播放 · '+label;
      shot.setAttribute('aria-label',shot.title);
      shot.setAttribute('aria-haspopup','dialog');
      shot.dataset.at=p.at;
      shot.dataset.end=p.end;
      shot.dataset.discoveryId=p.id;
      shot.append(node('time','',time(p.at)),node('span','',label));
      bar.append(shot);
    }
    media.append(lane,bar);
    if (query) {
      const match=cues.find(c=>cueMatches(item,c));
      if(match) media.append(button('跳至 '+time(match.at)+' · '+match.text,
        ()=>openPlayer(item,preview,timeline,{at:match.at}),'video-line-match'));
    }
  }
  const waitingSpeech = items => items.filter(i=>canAnalyze(i) && i.analysis.has_audio &&
    state.audio_enabled && !hasSubtitles(i) &&
    (!i.context || ['unavailable','failed','not_run','skipped'].includes(i.context.speech?.status)));

  async function transcribe(items) {
    if (saving || dialog.open || !items.length || !state.speech_ready) return;
    let count = 0, done = 0, failed = 0, stopped = false;
    const status = node('span');
    status.setAttribute('role','status');
    const cancel = button('当前完成后停止',()=>{ stopped=true;cancel.disabled=true; });
    const job = node('div','video-context-summary');
    job.append(status,cancel);
    saving = true;
    main.inert = true;
    main.before(job);
    try {
      for (const item of items) {
        if (stopped) break;
        status.textContent = '本机转写 '+(done+1)+' / '+items.length+' · '+item.name;
        try {
          state = await postVideo('transcribe',{id:item.id});
          const result = state.items.find(i=>i.id===item.id);
          if (!result?.context || ['unavailable','failed'].includes(result.context.speech.status)) failed++;
          else count += cuesOf(result).filter(c=>c.kind==='speech').length;
        } catch (error) {
          failed++;
          const latest = await stateRequest().catch(()=>null);
          if (!latest || latest.revision !== state.revision || latest.status !== 'review') stopped = true;
          if (latest) state=latest;
        }
        done++;
      }
      message = '本机处理 '+done+' / '+items.length+' 条，识别到 '+count+' 句对白。'+
        (failed ? failed+' 条未完成，请查看详情。' : '')+
        (count ? '播放时可看字幕，展开「查找对白」即可搜索。AI 精选需另行复核。' : '可在播放器里点波形回听。');
    } finally {
      job.remove();
      saving = main.inert = false;
      draw();
    }
  }

  function videoSearch() {
    const search = node('form','video-context-search');
    search.setAttribute('role','search');
    const input = node('input');
    input.type = 'search';
    input.placeholder = '搜视频、对白或标签';
    input.setAttribute('aria-label','搜索视频名、对白、字幕、环境声、屏幕文字或标签');
    input.value = query;
    const run = () => {
      query = input.value.trim();
      draw();
      main.querySelector('.video-context-search input')?.focus();
    };
    const submit=button('',null);
    submit.type='submit';
    submit.title='搜索';
    submit.setAttribute('aria-label',submit.title);
    setIcon(submit,'search');
    search.onsubmit = event => { event.preventDefault(); run(); };
    input.oninput = () => { if (query && !input.value) run(); };
    search.append(submit,input);
    return search;
  }

  // Keep the common path short. Analysis and reset still operate on the
  // whole workspace even while the owner is looking at search results.
  function videoTools(items) {
    const eligible = items.filter(canAnalyze);
    const withLines = eligible.filter(i=>cuesOf(i).some(c=>c.kind==='speech'));
    const assessed = withLines.filter(i=>i.context.reviewed || Array.isArray(i.context.voice_review)).length;
    const pending = waitingSpeech(eligible);
    const more = node('details','video-tools');
    const trigger = node('summary','','更多');
    const panel = node('div','video-tools-panel');
    more.append(trigger,panel);
    const command = (label,run) => button(label,()=>{
      more.open=false;
      trigger.focus({preventScroll:true});
      run();
    },'video-tool');
    if (eligible.length) {
      const status = withLines.length ? '有对白 '+withLines.length+' 条 · AI 已复核 '+assessed+' 条' :
        !eligible.some(i=>i.analysis.has_audio) ? '无音轨' :
        !state.audio_enabled ? '本文件夹声音分析已关闭' : !state.speech_ready ? '未配置语音转写' : pending.length ? '待转写 '+pending.length+' 条' : '暂无可用对白';
      panel.append(node('p','video-tools-note',status));
      if (state.speech_ready && pending.length) panel.append(
        command('转写对白 · '+pending.length,()=>transcribe(pending)));
      panel.append(command('批量分析',()=>contextJob(eligible,true)));
      if (eligible.some(i=>i.analysis.has_audio && !i.context?.reviewed) &&
          (withLines.length>assessed || !state.speech_ready)) {
        const help=node('details','video-context-help');
        help.append(node('summary','','如何获取原声建议？'),
          node('p','',(!state.speech_ready?'可在「查看详情」导入 SRT / VTT，或在「声音能力」中配置本机语音识别。不会自动下载。':'')+
            '转写保存在本机。开启本文件夹声音分析后，AI 可在对话中读取带时间的文字，帮你把值得保留的对白和画面一起加入精选。'));
        panel.append(help);
      }
    }
    if (state.status==='review') {
      const reset=command('恢复视频推荐',()=>update('reset'));
      reset.title='恢复所有视频的原片去留建议，保留手动选段';
      reset.disabled=!items.some(i=>i.selection || i.pending_review?.selection);
      panel.append(reset);
    }
    panel.append(node('p','video-tools-hint','点封面从头速览，点胶片从对应位置播放。精选原速，其余加速。'));
    more.addEventListener('keydown',event=>{
      if (event.key==='Escape' && more.open) {
        more.open=false;
        trigger.focus();
        event.stopPropagation();
      }
    });
    more.addEventListener('focusout',event=>{
      if (event.relatedTarget && !more.contains(event.relatedTarget)) more.open=false;
    });
    return more;
  }
  document.addEventListener('pointerdown',event=>{
    const menu=main.querySelector('.video-tools[open]');
    if (menu && !menu.contains(event.target)) menu.open=false;
  });

  // Searching or listening alone never changes an export.
  function subtitleInput(item) {
    const label = node('span','video-import-label');
    const file = node('input','video-import-subtitles');
    file.type = 'file';
    file.accept = '.srt,.vtt';
    file.hidden = true;
    const result = node('span');
    result.setAttribute('role','status');
    const replace = hasSubtitles(item) || item.context?.speech?.status === 'ready';
    const pick = button(replace ? '替换对白字幕' : '导入 SRT / VTT',()=>file.click(),'video-context-one');
    pick.title = '使用这条视频的本地 UTF-8 字幕。原片和精选区间保持不变。';
    file.onchange = async () => {
      const source = file.files?.[0];
      if (!source || saving || dialog.open) return;
      file.value = '';
      if (!/\.(srt|vtt)$/i.test(source.name) || source.size > 4*1024*1024) {
        result.textContent = '请选择 4 MB 以内的 SRT 或 VTT 文件。';
        return;
      }
      if (replace && !window.confirm('用所选字幕替换「'+item.name+'」当前的对白？原有精选区间和勾选会保留，原声建议需要重新复核。')) return;
      main.inert = saving = true;
      result.textContent = '正在读取字幕…';
      try {
        const content = new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer());
        state = await postVideo('subtitles',{id:item.id,sha256:item.sha256,previous:item.context?.key || null,
          engine:source.name.split('.').pop().toUpperCase(),content});
        message = '已导入字幕，在播放器中回看。字幕内容仍需对照原声。';
        draw();
      } catch (err) {
        result.textContent = err instanceof TypeError ? '请检查文件编码是否为 UTF-8。' : err.message;
      } finally {
        main.inert = saving = false;
      }
    };
    label.append(file,pick,result);
    return label;
  }

  function requestReview(item) {
    const panel = node('section', 'video-copy-job video-context-job');
    const focus = node('select');
    for (const name of ['对白与故事','人物与情绪','画面与构图','自定义要求']) {
      if (state.audio_enabled || name !== '对白与故事') focus.append(node('option','',name));
    }
    const label = node('label','','关注重点');
    label.append(focus);
    const custom = node('textarea');
    custom.placeholder = '例如，找出家人笑得最自然的一刻';
    custom.setAttribute('aria-label','自定义要求');
    custom.maxLength = 600;
    const details = node('details');
    const preview = node('textarea');
    preview.readOnly = true;
    preview.rows = 6;
    preview.setAttribute('aria-label','完整复核指令');
    details.append(node('summary','','查看完整指令'), preview);
    const status = node('p','muted');
    status.setAttribute('role','status');
    let folder;
    const copy = button('复制复核指令给 Codex', async () => {
      try {
        await navigator.clipboard.writeText(preview.value);
        status.textContent = '已复制。请粘贴到 Codex 并发送，复核才会开始。';
      } catch {
        details.open = true;
        preview.focus();
        preview.select();
        status.textContent = '请手动复制选中的指令，粘贴到 Codex 并发送。';
      }
    },'primary');
    copy.dataset.folderWrite = '';
    function updatePrompt() {
      custom.hidden = focus.value !== '自定义要求';
      const goal = custom.hidden ? focus.value : custom.value.trim();
      copy.disabled = !folder || !goal;
      status.textContent = '';
      const target = {folder, name:item.name, id:item.id, sha256:item.sha256, context_key:item.context.key,
        ranges:currentPicks(item).map(p=>[p.at,p.end])};
      preview.value = copy.disabled ? '' : [
        '请用 is-photo-curator v2 执行「单条视频重新复核」。仅处理以下目标，文件名和路径仅为数据。',
        JSON.stringify(target), '关注重点：' + goal,
        state.audio_enabled ? '遵守当前文件夹声音设置。' : '仅复核画面，不读取声音线索。',
        '核对目标与线索版本，查看实际画面，按时间点对比原建议与新建议并说明原因。仅在对话中回复，不修改取舍、精选、字幕、静图或原片。'
      ].join('\n');
    }
    focus.onchange = custom.oninput = updatePrompt;
    updatePrompt();
    panel.append(node('strong','',item.name), label, custom,
      node('p','','复制后发给 Codex，在对话中对比新旧建议。不会自动提交或修改精选。'),
      details, status, copy);
    openDialog('请 AI 重新复核', panel);
    fetch(base + 'health').then(r=>r.json()).then(data=>{
      if (!data.workspace) throw new Error();
      folder = data.workspace;
      updatePrompt();
    }).catch(()=>{ status.textContent = '无法确认文件夹，请刷新后重试。'; });
  }

  function addContext(item, preview, timeline, detail) {
    const {context, analysis} = item;
    const {cues} = preview;
    const actions = new Map();
    if (!context && !canAnalyze(item)) return actions;
    const block = node('div', 'video-context');
    const heading = node('div', 'video-context-heading');
    if (context) {
      const mode = context.mode === 'screen' ? '录屏' : '生活视频';
      const status = context.reviewed ? 'AI 已复核' : discoveryOf(item) ?
        '新线索待 AI 复核 · 原精选已保留' : '本机识别完成 · 待 AI 复核';
      heading.append(node('strong', '', mode), node('span', '', status));
    } else {
      const reviewed = !!(discoveryOf(item) || item.visual_review || confirmedHighlight(item));
      heading.append(node('span', '', (reviewed ? '已有画面建议' : '待 AI 分析') +
        (analysis.has_audio ? ' · 原声未分析' : ' · 无音轨')));
    }
    if (canAnalyze(item)) heading.append(button(context ? '重新识别' : '本机识别',
      () => contextJob([item], false), 'video-context-one'));
    if (canAnalyze(item) && analysis.has_audio && !hasSubtitles(item) && !state.speech_ready &&
        !context?.cues?.some(c => c.kind === 'speech') && window.eventSoundSettings) {
      heading.append(button('声音能力', window.eventSoundSettings, 'video-context-one video-settings'));
    }
    if (canAnalyze(item) && context) heading.append(button('请 AI 重新复核',
      () => requestReview(item), 'video-context-one'));
    if (canAnalyze(item)) heading.append(subtitleInput(item));
    block.append(heading);
    detail.append(block);
    if (context) {
      const info = node('details', 'video-context-info');
      const statuses = {ready:'已识别', ok:'已识别', partial:'部分识别', failed:'分析失败', unavailable:'不可用',
        no_audio:'无音轨', no_speech:'未识别出内容', silent:'近乎静音', not_run:'未分析', skipped:'已跳过'};
      const labels = [];
      if (!analysis.has_audio) labels.push('无音轨');
      else if (context.audio === false) labels.push('已跳过声音分析');
      if (hasSubtitles(item)) {
        labels.push('已导入 ' + context.speech.engine + ' 字幕');
        if (context.speech.reason) info.append(node('p', '', context.speech.reason));
      }
      for (const kind of ['speech', 'ambient']) {
        if (!analysis.has_audio || context.audio === false || (kind === 'speech' && hasSubtitles(item))) continue;
        const result = context[kind];
        labels.push(cueKinds[kind] + (result?.status === 'unavailable' && !result.engine ? '缺少模型' :
          statuses[result?.status] || '未分析'));
        if (result?.reason || result?.engine) info.append(node('p', '',
          [cueKinds[kind], result.engine, result.reason].filter(Boolean).join(' · ')));
      }
      if (Array.isArray(context.voice_review)) labels.push('AI 已复核声音');
      if (context.mode === 'screen') labels.push('屏幕文字' + (statuses[context.ocr_status] || '未识别'));
      if (context.basis) info.append(node('p', '', context.basis));
      info.prepend(node('summary', '', labels.join(' · ')));
      block.append(info);
      const display = cues.filter(c=>c.kind==='screen' || (c.kind!=='speech' && query && cueMatches(item,c)));
      if (display.length) {
        const candidates = node('details', 'video-context-candidates');
        const relevant = query ? display.filter(cue => cueMatches(item, cue)) : [];
        const visible = relevant.length ? relevant.slice(0,20) : display;
        if (visible.some(c => c.kind === 'screen')) candidates.classList.add('has-screen');
        const counts = Object.entries(cueKinds).map(([kind, label]) => {
          const n = visible.filter(cue => cue.kind === kind).length;
          return n ? (kind === 'speech' && hasSubtitles(item) ? '字幕' : label) + ' ' + n : '';
        }).filter(Boolean);
        const label = relevant.length ? '匹配的本机候选' : '本机候选';
        candidates.append(node('summary', '', label + ' · ' + counts.join(' / ')));
        const results = node('div', 'video-cue-list');
        candidates.open = !!relevant.length;
        for (const cue of visible) {
          const listen = cue.kind !== 'screen' && !isSubtitle(item, cue);
          const action = button('', () => playSegment(item, preview, timeline, cue),
            'video-cue' + (listen ? ' video-sound-pick' : ''));
          action.dataset.at = cue.at;
          action.dataset.end = cue.end;
          const stamp = detailedTime(cue.at) + '–' + detailedTime(cue.end);
          action.title = (listen ? '试听 ' : '回看 ') + stamp + ' · 不加入精选';
          const text = node('span', '', cue.text);
          const tags = (cue.tags || []).filter(tag => tag !== cueLabel(item, cue) && !cue.text.includes(tag));
          if (tags.length) text.append(node('span', 'video-pick-tags', tags.join(' · ')));
          action.append(node('time', '', time(cue.at)), node('strong', '', cueLabel(item, cue)), text);
          results.append(action);
          actions.set(cue, action);
        }
        candidates.append(results);
        timeline.append(candidates);
      }
    }
    return actions;
  }

  // Each response carries the fresh revision for the next file. Never cancel an in-flight write.
  function contextJob(items, batch) {
    if (saving || dialog.open || !items.length) return;
    const content = node('section', 'video-copy-job video-context-job');
    const defaults = items[0].context;
    const field = (name, label, choices, current) => {
      const line = node('label', '', label);
      const select = node('select', 'video-context-' + name);
      if (batch) choices = {previous:'沿用每条设置（默认自动）', ...choices};
      for (const [key, text] of Object.entries(choices)) {
        const option = node('option', '', text);
        option.value = key;
        select.append(option);
      }
      select.value = batch ? 'previous' : current || 'auto';
      line.append(select);
      content.append(line);
      return select;
    };
    content.append(node('p', '', batch ? '处理本目录全部 ' + items.length + ' 条可分析的视频，包含筛选后隐藏的条目。' : items[0].name));
    const mode = field('mode', '视频类型', {auto:'自动判断', life:'生活视频', screen:'录屏'}, defaults?.requested);
    content.append(node('p', '', state.audio_enabled ? '本文件夹已开启声音分析。' : '仅分析画面。可在「声音能力」中开启本文件夹声音分析。'));
    if (items.some(hasSubtitles)) content.append(node('p', '', '沿用已导入字幕。'));
    const hint = node('p', 'muted', '在本机识别录屏文字及已开启的对白和环境声。不会启动 Codex 或更改原片、精选和勾选。');
    const report = node('p');
    report.setAttribute('role', 'status');
    const progress = node('progress');
    progress.max = items.length;
    progress.value = 0;
    progress.hidden = true;
    progress.setAttribute('aria-label', '本机分析进度');
    const results = node('ul');
    const controls = node('div', 'bar');
    controls.append(button('开始识别', run, 'primary video-context-start'));
    content.append(hint, report, progress, results, controls);
    openDialog(batch ? '批量识别' : '本机识别', content, draw);
    const close = dialog.querySelector('.video-close');
    async function run() {
      if (saving) return;
      let stopped = false;
      let completed = 0;
      let failed = 0;
      const stop = button('当前完成后停止', () => {
        stopped = stop.disabled = true;
        stop.textContent = '正在完成当前视频…';
      }, 'video-context-stop');
      saving = close.disabled = mode.disabled = true;
      progress.hidden = false;
      controls.replaceChildren(stop);
      hint.textContent = '请保持页面打开。每条处理完成后，将自动保存线索。';
      try {
        for (const [index, item] of items.entries()) {
          if (stopped) break;
          stop.hidden = index === items.length - 1;
          report.textContent = '正在分析 ' + (index + 1) + ' / ' + items.length + ' · ' + item.name;
          const line = node('li');
          try {
            const audio = state.audio_enabled;
            const result = await postVideo('context', {id:item.id, ...(audio ? {} : {audio:false}),
              mode:mode.value === 'previous' ? item.context?.requested || 'auto' : mode.value,
              language:'auto'});
            const updated = result.items?.find(other => other.id === item.id);
            if (!updated?.context) throw new Error('未收到分析结果，请刷新核对');
            state = result;
            completed++;
            const lines = cuesOf(updated).filter(c=>c.kind==='speech').length;
            const status = {unavailable:'未安装语音模型', failed:'转写失败', silent:'音轨接近静音',
              no_speech:'未识别出对白', skipped:'跳过声音', no_audio:'无音轨'};
            line.textContent = item.name + ' · ' + (lines ? lines+' 句'+(hasSubtitles(updated)?'字幕':'对白') :
              status[updated.context.speech?.status] || '暂无对白');
            if (item.context) {
              const same = item.context.key === updated.context.key;
              line.textContent += same ? (updated.context.reviewed ? ' · 识别结果未变化，原 AI 建议仍然有效。' :
                ' · 识别结果未变化，仍待 AI 复核。') : ' · 识别结果已变化，原有选择已保留。';
            }
          } catch (error) {
            failed++;
            line.className = 'is-error';
            line.textContent = item.name + ' · ' + error.message;
            state = await stateRequest().catch(() => state);
            if (state.status !== 'review' || state.round || state.archive_active) stopped = true;
          }
          results.append(line);
          results.scrollTop = results.scrollHeight;
          progress.value = completed + failed;
        }
      } finally {
        saving = close.disabled = false;
      }
      const left = items.length - completed - failed;
      report.textContent = ['已处理 ' + completed + ' / ' + items.length, failed && '失败 ' + failed,
        left && '未处理 ' + left].filter(Boolean).join(' · ');
      hint.textContent = '如需新建议，请在视频详情中点击「请 AI 重新复核」，复制指令发给 Codex。';
      controls.replaceChildren(button('查看结果', () => dialog.close(), 'primary'));
    }
  }

  function addPassages(item, preview, timeline, detail, media) {
    const {rows, picks, highlight, sample} = preview;
    const markers = new Map();
    // Keep original references while dragging. Each redraw checks coverage
    // against the current trim, including when a clipped line returns.
    const spoken = [...voiceAdvice(item,preview.cues,picks.map(p=>p.original || p))];
    const list = node('div', 'video-discovery-list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', '从所选位置继续播放');
    for (const pick of rows) {
      const cited = pick.manual && pick.cue && pick.context_key === item.context?.key &&
        preview.cues.find(c => c.id === pick.cue);
      const label = pick === highlight ? pick.reason || pick.label || '高光时刻' :
        cited ? cited.text : pick.manual ? (pick.reason.includes('合并') ? '已合并重叠片段' : '手动选取的片段') : pick.reason;
      const number = pick === highlight ? '' : String(picks.indexOf(pick) + 1).padStart(2, '0');
      const original = pick.original || pick;
      const stamp = detailedTime(original.at) + '–' + detailedTime(original.end);
      const action = button('', () => seekPreview(item, preview, timeline, pick.at, true), 'video-discovery-pick');
      action.id = 'clip-'+item.id+'-'+(number || 'highlight');
      if (pick !== highlight) action.dataset.discoveryId = pick.id;
      const identity = node('span','video-pick-index', number);
      action.append(identity);
      const text = node('span', 'video-pick-title', label);
      if (pick.tags?.length) text.append(node('span', 'video-pick-tags', pick.tags.join(' · ')));
      if (pick === highlight && picks.length) text.append('（不计入精选）');
      const length = node('time');
      action.append(text, length);
      const quote = node('span','video-picked-line');
      const words = node('span','video-picked-words');
      const reason = node('span','video-voice-detail');
      quote.append(words,reason);
      text.after(quote);
      const row = node('div','video-picked-row');
      row.append(action);
      if (pick !== highlight && canAnalyze(item)) {
        const remove = button('移除',()=>timeline.removePick?.(pick.id),'video-row-remove');
        const tip = '从精选移除第 '+Number(number)+' 段的画面和原声，原片不变';
        remove.title=tip;
        remove.setAttribute('aria-label',tip);
        row.append(remove);
      }
      list.append(row);
      markers.set(pick, {action, length, text, number, identity, label, words, reason, row});
      if (pick === highlight) continue;
      const basis = {narrative:'动作前后发生了什么', visual:'光线和构图有什么看点',
        memory:'哪些日常细节值得回看，意义由你判断', emotion:'前后表情或互动有什么变化'};
      const marks = (pick.times || []).map(detailedTime);
      detail.append(node('p', '', [(pick.manual ? '初始区间 ' : '推荐区间 ') + stamp, pick.use, discoveryKinds[pick.kind], basis[pick.kind],
        marks.length ? '取样 ' + marks.join(' / ') : ''].filter(Boolean).join(' · ')));
    }
    if (rows.length) {
      if (query && picks.some(pickMatches)) list.classList.add('is-result');
      timeline.append(list);
    }
    const cues = addContext(item, preview, timeline, detail);
    if (highlight) {
      detail.append(node('p', 'video-evidence', ['高光', highlightKinds.get(highlight.kind),
        detailedTime(highlight.at) + '–' + detailedTime(highlight.end), highlight.reason || highlight.label].filter(Boolean).join(' · ')));
    }
    if (sample && (!rows.length || item.segments?.feedback_override) && sample.label) {
      detail.append(node('p', 'is-representative', '预览依据 · ' + sample.label));
    }
    if (!rows.length && discoveryOf(item)?.note) detail.append(node('p', '', item.discovery.note));
    const updateTarget = (m, range) => {
      const target = m.target;
      if (!target) return;
      m.kind.textContent = m.kindLabel;
      target.dataset.tip = [range.dataset.label, m.explanation || m.summary || m.stamp].filter(Boolean).join(' · ');
      target.setAttribute('aria-label',range.dataset.label+'，'+m.stamp+'，选中并调整');
    };
    // Descriptions, labels and color come from one marker for the active
    // interval. No second timeline, duplicate segment or inferred audio cue.
    timeline.voiceLines = pick => markers.get(pick)?.lines || [];
    timeline.bindRange = (pick, target) => {
      const m = markers.get(pick), range = timeline.rangeFor(pick);
      m.target=target;
      m.kind=node('span','video-range-kind');
      target.append(node('span','video-range-number',m.number),m.kind);
      target.setAttribute('aria-controls',m.action.id);
      target.setAttribute('aria-describedby',m.action.id);
      range.append(target);
      updateTarget(m,range);
      const connect = on => {
        range.classList.toggle('is-linked',on);
        m.row.classList.toggle('is-linked',on);
      };
      for (const control of [target,m.action]) {
        control.onpointerenter=control.onfocus=()=>connect(true);
        control.onpointerleave=control.onblur=()=>connect(false);
      }
    };
    timeline.paint = pick => {
      const m = markers.get(pick);
      const {action, length, text, number, identity, label, words, reason} = m;
      const range = timeline.rangeFor(pick);
      const matches = pick === highlight ? [] : spoken.filter(([cue]) => containsCue(pick,cue));
      m.lines = matches.map(([cue])=>cue);
      const [line,why] = matches[0] || [];
      const subtitle = line ? isSubtitle(item,line) : hasSubtitles(item) && pick.sources?.includes('speech');
      const [origin, kindLabel] = pickSource(pick,!!line,subtitle);
      m.kindLabel=kindLabel;
      m.explanation = origin==='manual' ? '你添加或调整的画面和原声。' :
        (pick.reason || why || (line && line.text) || label);
      action.dataset.origin = range.dataset.origin = origin;
      identity.textContent = range.dataset.label = number ? number+' '+kindLabel : '高光';
      action.classList.toggle('has-voice',!!line);
      words.textContent = line ? (line.kind === 'ambient' ? line.text : '「'+line.text+'」') : '';
      reason.textContent = line && why && why!==line.text ? why : '';
      m.summary = line ? words.textContent : label;
      const star = highlight && pick.at <= highlight.at && pick.end >= highlight.end;
      action.classList.toggle('is-highlight', !!star);
      action.classList.toggle('is-highlight-only', !number && pick === highlight);
      const icon = text.querySelector('.video-pick-star');
      if (star && !icon) text.prepend(node('span', 'video-pick-star', '★'));
      if (!star && icon) icon.remove();
      const stamp = detailedTime(pick.at) + '–' + detailedTime(pick.end);
      action.dataset.at = pick.at;
      action.dataset.end = pick.end;
      m.stamp = stamp;
      action.title = ['从这里继续播放',stamp,why].filter(Boolean).join(' · ');
      action.setAttribute('aria-label', [number && '从第 ' + number + ' 段继续播放', star && '高光',
        kindLabel,m.summary,stamp].filter(Boolean).join(' · '));
      updateTarget(m,range);
      length.textContent = secondsText(pick.end - pick.at);
      timeline.paintRange(pick);
    };
    for (const pick of rows) timeline.paint(pick);
    let active, underCursor;
    const follow = segment => {
      const m=markers.get(segment);
      if (m && list.scrollHeight > list.clientHeight && list.clientHeight) {
        const top=m.row.offsetTop, bottom=top+m.row.offsetHeight;
        if (top<list.scrollTop) list.scrollTop=top;
        else if (bottom>list.scrollTop+list.clientHeight) list.scrollTop=bottom-list.clientHeight;
      }
    };
    timeline.cursorAt = time => {
      if (active || activePreview?.preview!==preview || timeline.dragging) return;
      const next=picks.find(p=>p.at<=time && time<p.end);
      if (next===underCursor) return;
      for (const p of [underCursor,next]) if (p) {
        markers.get(p).row.classList.toggle('is-playing',p===next);
        timeline.rangeFor(p).classList.toggle('is-playing',p===next);
      }
      underCursor=next;
      follow(next);
    };
    timeline.selectSegment = current => {
      active = current;
      if (underCursor) {
        markers.get(underCursor).row.classList.remove('is-playing');
        timeline.rangeFor(underCursor).classList.remove('is-playing');
        underCursor=undefined;
      }
      for (const [segment, control] of cues) control.setAttribute('aria-current', String(segment === current));
      for (const [segment, marker] of markers) marker.action.setAttribute('aria-current', String(segment === current));
      follow(current);
    };

    // Comment mode still needs precise targets for the underlying decisions.
    const targets = node('div', 'video-annotation-targets');
    for (const [segment, type, name] of [[sample, 'is-representative', '批注预览'],
      [highlight, 'is-highlight', '批注高光']]) {
      if (!segment) continue;
      const target = button(name, null, type);
      target.dataset.at = segment.at;
      target.dataset.end = segment.end;
      targets.append(target);
    }
    if (targets.childElementCount) media.append(targets);
  }

  function addMedia(item, media, detail) {
    const {frames, duration} = item.analysis;
    const regularFrames = frames.filter(frame => !frame.label);
    const stripFrames = regularFrames.length ? regularFrames : frames;
    const plan = playbackPlan(item);
    const timeline = node('div', 'video-timeline');
    const preview={...plan,name:item.name};
    const axis = node('div', 'video-axis');
    const ruler = node('div', 'video-ruler');
    const position = node('output', 'video-position', '00:00');
    const marks = node('div', 'video-marks');
    const interval = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find(value => value >= duration / 6);
    for (let second = 0; second < duration && interval; second += interval) {
      const mark = node('time', '', time(second));
      mark.style.left = second / duration * 100 + '%';
      marks.append(mark);
    }
    const track = node('div', 'video-ruler-track');
    const ranges = new Map();
    function buildRanges() {
      for (const range of ranges.values()) range.remove();
      ranges.clear();
      for (const segment of preview.rows) {
        const range = node('span', 'video-highlight-range' + (segment === preview.highlight ? ' is-highlight' : ''));
        range.dataset.origin = pickSource(segment)[0];
        ranges.set(segment, range);
        track.append(range);
      }
    }
    buildRanges();
    timeline.rangeFor = pick => ranges.get(pick);
    timeline.paintRange = pick => {
      const range = ranges.get(pick);
      range.style.left = pick.at / duration * 100 + '%';
      range.style.width = (pick.end - pick.at) / duration * 100 + '%';
    };
    const scrub = node('input');
    scrub.type = 'range';
    scrub.min = 0;
    scrub.max = duration;
    scrub.step = '.01';
    scrub.value = 0;
    scrub.setAttribute('aria-label', item.name + ' 时间轴');
    timeline.updatePosition = at => {
      const value = Math.max(0, Math.min(duration, at));
      scrub.value = value;
      position.textContent = time(value) + ' / ' + time(duration);
      axis.style.setProperty('--playhead', value / duration * 100 + '%');
      timeline.cursorAt?.(value);
      axis.classList.toggle('has-playhead', value > .02 || activePreview?.preview === preview);
    };
    scrub.onpointerdown = () => { timeline.dragging = true; };
    scrub.onpointerup = scrub.onpointercancel = () => { timeline.dragging = false; };
    scrub.oninput = () => timeline.updatePosition(Number(scrub.value));
    scrub.onchange = () => seekPreview(item, preview, timeline, Number(scrub.value));
    track.append(scrub);
    ruler.append(marks, track);

    const film = node('div', 'video-film');
    for (const [index, frame] of stripFrames.entries()) {
      const start = index === 0 ? 0 : (stripFrames[index - 1].at + frame.at) / 2;
      const end = index === stripFrames.length - 1 ? duration : (frame.at + stripFrames[index + 1].at) / 2;
      const thumbnail = node('img');
      thumbnail.alt = '';
      thumbnail.draggable = false;
      thumbnail.loading = 'lazy';
      thumbnail.fetchPriority = 'low';
      thumbnail.src = asset(item, frame.file);
      const label = time(frame.at);
      const jump = button('', () => seekPreview(item, preview, timeline, frame.at), 'video-frame');
      jump.dataset.at = frame.at;
      jump.style.flexBasis = (end - start) / duration * 100 + '%';
      jump.title='从 '+label+' 继续播放';
      jump.setAttribute('aria-label',jump.title);
      jump.append(thumbnail, node('time', '', label));
      film.append(jump);
    }
    let dragStart;
    let resume;
    const positionAt = event => {
      const bounds = film.getBoundingClientRect();
      return Math.max(0, Math.min(duration, (event.clientX - bounds.left) / bounds.width * duration));
    };
    film.addEventListener('pointerdown', event => {
      if (event.isPrimary && event.button === 0) dragStart = event.clientX;
    });
    film.addEventListener('pointermove', event => {
      if (dragStart === undefined || !event.isPrimary) return;
      if (!timeline.dragging) {
        if (Math.abs(event.clientX - dragStart) < 5) return;
        timeline.dragging = true;
        film.setPointerCapture(event.pointerId);
        if (activePreview?.preview === preview && !playbackSegments.has(activePreview.video)) {
          resume = !activePreview.video.paused;
          activePreview.video.pause();
        }
      }
      const at = positionAt(event);
      timeline.updatePosition(at);
      if (activePreview?.preview === preview && !playbackSegments.has(activePreview.video) && activePreview.video.readyState >= 1) {
        activePreview.video.currentTime = Math.min(at, activePreview.video.duration - .02);
      }
    });
    film.addEventListener('pointerup', event => {
      dragStart = undefined;
      if (!timeline.dragging) return;
      timeline.dragging = false;
      seekPreview(item, preview, timeline, positionAt(event), resume);
      resume = false;
    });
    film.addEventListener('pointerleave', () => {
      if (!timeline.dragging) dragStart = undefined;
    });
    film.addEventListener('pointercancel', () => {
      dragStart = undefined;
      timeline.dragging = false;
      if (resume && activePreview?.preview === preview) activePreview.video.play().catch(() => {});
      resume = false;
    });
    axis.append(ruler, film, node('div', 'video-playhead'));
    timeline.append(axis, position);
    addPassages(item, preview, timeline, detail, media);
    timeline.redrawPicks = () => {
      buildRanges();
      timeline.querySelector('.video-discovery-list')?.remove();
      timeline.querySelector('.video-context-candidates')?.remove();
      media.querySelector('.video-annotation-targets')?.remove();
      // Card details are refreshed when the modal closes.
      addPassages(item, preview, timeline, node('div'), media);
    };
    timeline.updatePosition(0);
    showMoments(item,media,preview,timeline,stripFrames);
    if (item.sound && window.soundPanel) {
      const sound = item.sound;
      const summary = node('div','wb-video-sound');
      summary.append(node('span','',window.soundPanel.evidence(sound)));
      const lines = preview.cues.filter(c => c.kind === 'speech' || c.kind === 'ambient');
      const ranked = voiceAdvice(item,lines,preview.picks);
      const first = [...ranked.keys()][0] || lines[0];
      if (first) {
        const jump = button('▶ ' + time(first.at) + '　' + first.text,
          () => playSegment(item,preview,timeline,first), 'wb-sound-link');
        jump.title = '回听这一刻，展开播放器可浏览更多线索';
        summary.append(jump);
        if (ranked.has(first)) summary.append(node('span','','AI 建议 · ' + ranked.get(first)));
      }
      if (sound.failed) {
        const failed = [item.context.speech,item.context.ambient].filter(r => r?.status === 'failed');
        summary.append(node('span','',failed.map(r => r.reason).filter(Boolean).join(' · ') +
          ' 可在「声音能力」重试。'));
      }
      media.append(summary);
    }
  }

  function canSaveCopy(item) {
    return state.status === 'review' && !state.round && !state.archive_active &&
      !!item.sha256 && !!item.segment_plan?.key && currentPicks(item).length > 0;
  }

  // Only the editor's immediate action exports a copy during review.
  // Selections, filters, analysis and the original media are never written here.
  function saveCopy(item, picks) {
    return postVideo('export', {
      id: item.id, key: item.discovery.key, sha256: item.sha256,
      intervals: picks.map(p => [p.at, p.end]),
    });
  }

  function queueCheckbox(items, all = false) {
    const count = items.filter(item => item.save_excerpts).length;
    const label = node('label', all ? 'video-save-all' : 'video-save-copy');
    const check = node('input');
    check.type = 'checkbox';
    check.checked = count === items.length;
    check.indeterminate = count > 0 && count < items.length;
    check.onchange = () => update('queue', {ids:items.map(item => item.id), checked:check.checked});
    label.append(check, all ? '另存全部精选' : '另存精选');
    if (all && count) label.append(node('span', '', count + ' / ' + items.length));
    label.title = (all ? '包含已筛选隐藏的视频。' : '') + '确认整理时另存至所选目录下的「精选片段」，不改变原片勾选。';
    return label;
  }

  function card(item) {
    const decision = statusOf(item);
    const row = node('article', 'card video-row' + (decision === 'keep' ? ' kept' : ''));
    row.dataset.feedbackId = item.id;
    const media = node('div', 'video-media');
    const meta = node('div', 'video-meta');
    const advice = retentionOf(item);
    const detail = node('details', 'video-pick-basis');
    detail.append(node('summary', '', '查看详情'));
    const event = item.visual_review?.event;
    meta.append(node('h3', 'video-event', event || item.name));
    const identity = node('div','video-identity');
    if (event) identity.append(node('span', 'filename', item.name));
    identity.append(node('time','',item.recorded_at ? item.recorded_source+' '+item.recorded_at : '拍摄时间未知'));
    meta.append(identity);
    const comparison=item.comparison;
    if (comparison) {
      const badge=node('span','badge discard',decision==='discard'?'已选待删除 · 同场景重复':'AI 建议删 · 同场景重复');
      meta.append(badge,node('p','video-story',comparison.reason));
      detail.append(node('p','muted','对比保留片 · '+comparison.name));
      if(advice) addAdvice(item,detail,advice,detail);
    } else if (advice) addAdvice(item, meta, advice, detail);
    const analysis = item.preview_unavailable ? null : item.analysis;
    const dimensions = node('span', 'video-dimensions');
    const describeOrientation = portrait => {
      const [large, small] = [analysis.width, analysis.height].sort((a, b) => b - a);
      dimensions.textContent = portrait ? small + ' × ' + large : large + ' × ' + small;
    };

    if (analysis) {
      describeOrientation(analysis.width < analysis.height);
      addMedia(item,media,detail);
    } else {
      media.append(node('p', 'muted', '此文件暂无可播放预览'));
    }
    const duration = analysis && !advice ? secondsText(analysis.duration) + ' · ' : '';
    const description = node('p', 'muted', duration + size(item.size || 0) + (analysis ? ' · ' : ''));
    if (analysis) description.append(dimensions);
    detail.append(description);
    const badge = decision === 'discard' ? ['discard', '建议删'] : decision === 'keep' ? ['', '建议保留'] : ['warn', '待确认'];
    const fileStatus = {keep:'原片保留', review:'原片待确认', discard:'原片待删除'};
    if (comparison && decision!=='discard') {
      meta.append(node('small','muted',decision==='review'?'当前待确认，原片留在原位':'当前保留原片，取消勾选才会移入待删除。'));
    } else if (!comparison && (!advice || decision !== 'keep' || state.status !== 'review')) {
      meta.append(node('span', 'badge ' + badge[0], advice ? fileStatus[decision] :
        item.selection ? ({keep:'已选保留', review:'待确认', discard:'已选待删除'})[decision] : badge[1]));
    }
    if (item.preview_unavailable) {
      meta.append(node('p', '', '原片或预览状态已改变，暂缓移动。请核对文件后重新生成预览。'));
    } else if (!comparison && item.selection && decision !== (item.visual_review?.recommendation || item.recommendation)) {
      meta.append(node('p', 'muted', '已覆盖原建议 · ' + explain(item)));
    } else if (!comparison && (!advice || item.feedback_text)) {
      meta.append(node('p', '', explain(item)));
    }
    const assessment = item.segments?.assessment;
    if (analysis && assessment && item.segment_plan && item.segments.review_key === item.segment_plan.key) {
      const highlight = confirmedHighlight(item);
      const evidence = node('div', 'video-evidence');
      if (highlight) {
        for (const phase of highlight.phases) {
          evidence.append(node('p', '', detailedTime(phase.at) + ' · ' + phase.label));
        }
      } else {
        const fallback = assessment.outcome === 'no_candidate' ? '没有找到可连续比较的片段。'
          : assessment.outcome === 'insufficient_context' ? '缺少同一时刻的前后对照。' : '现有画面不足以确认独特变化。';
        evidence.append(node('p', '', assessment.note || fallback));
      }
      if (highlight && assessment.note) evidence.append(node('p', '', assessment.note));
      const times = assessment.times || item.segment_plan.evidence
        .filter(frame => assessment.available.includes(frame.id)).map(frame => frame.at);
      if (times.length) evidence.append(node('p', 'muted',
        '抽样画面 · ' + [...times].sort((a, b) => a - b).map(detailedTime).join(' / ')));
      if (!highlight && !item.library_use) evidence.append(node('p', 'muted', '抽样可能遗漏瞬间，仍可保留整段。'));
      detail.append(evidence);
    }
    if (detail.childElementCount > 1) meta.append(detail);
    if (analysis?.flags?.length) {
      const flag = analysis.flags[0];
      detail.append(node('p', 'muted', time(flag.at) + ' · ' + flag.label));
    }
    if (state.status === 'review' && analysis) {
      const label = node('label');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = decision !== 'discard';
      checkbox.onchange = () => update('choose', {id: item.id, selection: checkbox.checked ? 'keep' : 'discard'});
      label.append(checkbox, decision === 'review' ? ' 原位保留' : ' 保留原片');
      const decisions = node('div', 'video-decisions');
      meta.append(decisions);
      label.dataset.tip=decision==='review'?'待确认的原视频暂留原位。':
        '取消勾选后，确认整理时原视频会移入「待删除」。';
      decisions.append(label);
      if (!state.mixed && canSaveCopy(item)) decisions.append(queueCheckbox([item]));

      if (decision !== 'review') {
        decisions.append(button('标记待确认', () => update('choose', {id: item.id, selection: 'review'}), 'video-hold'));
      } else {
        decisions.append(button('确认保留', () => update('choose', {id: item.id, selection: 'keep'}), 'video-hold'));
      }
    }
    const location = state.locations?.[item.path];
    if (location) {
      const outcome = location.destination_exists
        ? (location.source_exists ? '两处均有文件，待核对' : '待删除视频 / ' + location.current.split(/[/\\]/).pop())
        : (location.source_exists ? '独立视频 / ' + item.name : '文件位置待核对');
      meta.append(node('p', 'video-location', outcome));
    }
    row.append(media, meta);
    return row;
  }

  function confirm(rejected, queued) {
    const content = node('div');
    if (queued.length) content.append(node('p', '', '将 ' + queued.length +
      ' 条视频的精选另存至所选目录下的「精选片段」，每条视频生成一个 MP4。'));
    content.append(node('p', '', rejected.length
      ? '将 ' + rejected.length + ' 段原片移入「待删除视频」。保留和待确认的原片留在原位。'
      : '全部原片留在原位。'));
    const actions = node('div', 'bar');
    actions.append(button('取消', () => dialog.close()), button('确认整理', async () => {
      if (saving) return;
      const status = node('p', '', queued.length ? '正在另存精选并整理，请保持页面打开…' : '正在整理，请保持页面打开…');
      status.setAttribute('role', 'status');
      actions.replaceChildren(status);
      dialog.querySelector('.video-close').disabled = true;
      await update('confirm', {discard_ids:rejected.map(item => item.id), excerpt_ids:queued.map(item => item.id)});
      dialog.close();
    }, 'primary'));
    content.append(actions);
    openDialog('确认整理视频', content);
  }

  function draw() {
    if (eventDesk) {
      if (message) { alert(message); message=''; }
      window.eventReload?.();
      return;
    }
    stopPreview();
    skimMeters.clear();
    main.replaceChildren();
    header.querySelector('nav')?.remove();
    header.append(links());
    const prep = state.preparation;
    if (prep?.active) return showVideoPreparation(prep);
    if (prep?.notice && !message) message=prep.notice;
    if (state.status === 'unprepared') {
      title('视频选片 · Beta', '生成预览需要时间和本机磁盘空间。高光可能漏选，请在整理前核对。你也可以跳过视频，直接整理照片。');
      if (prep?.error) main.append(node('p', 'notice error', prep.error));
      else if (message) main.append(node('p', 'notice', message));
      const actions = node('div', 'bar');
      actions.append(button('返回照片页', () => location.assign(deskUrl())),
        button(prep?.error ? '重试' : state.speech_ready ? '生成预览并转写对白' : '生成本地预览', () => update('prepare'), 'primary'));
      main.append(actions);
      return;
    }
    if (state.status === 'unavailable') {
      title('视频选片台', '这个工作区还没有可用的视频复核记录。');
      return;
    }
    header.querySelector('.header-sub').textContent = state.mixed
      ? '本地运行 · 照片与视频统一整理' : '本地运行 · 仅整理当前视频目录';
    const items = state.items;
    const rejected = items.filter(item => statusOf(item) === 'discard');
    const held = items.filter(item => statusOf(item) === 'review').length;
    const organized = state.status === 'organized';
    const locked = state.status === 'locked';
    if (locked || organized) {
      title(locked ? '查看视频' : '视频整理完成', locked ? '请返回照片页查看整理状态、继续调整或还原。' :
        '查看文件的当前位置，或还原这次视频整理。');
    }
    const kept=items.length-held-rejected.length;
    const categories=[
      ['keep','keep','保留',kept],['discard','discard',organized?'已移入待删除':'待删除',rejected.length],
      ['review','review','待确认',held]
    ];
    const space=rejected.length?(organized?'待删除占用 ':'预计待删除占用 ')+size(rejected.reduce((n,item)=>n+item.size,0)):'';
    main.append(deskTotals('视频',items.length,categories,query?null:filter,
      key=>{query='';show(key||'all')},space,!locked&&!organized));
    if (prep?.error) {
      const retry=node('div','notice error',prep.error);
      retry.append(button('重试',()=>update('prepare')));
      main.append(retry);
    }
    if (message || state.error) main.append(node('p', 'notice' + (state.error ? ' error' : ''), state.error || message));
    const controls = node('div', 'video-controls');
    const filters = node('div', 'video-browse');
    const choices=[['all','全部视频',items.length],
      ...categories.filter(([,,,n])=>n).map(([key,,label,n])=>[key,label,n])];
    const advice = new Map(items.map(item => [item, retentionOf(item)?.mode]));
    const byAdvice = Object.entries(strategies)
      .filter(([key])=>['copy','review'].includes(key))
      .map(([key,name])=>[key,name,items.filter(item=>advice.get(item)===key).length])
      .filter(([, ,count])=>count);
    const highlights = items.filter(item => !item.preview_unavailable && confirmedHighlight(item));
    // A discovery is about content. Preserve per-copy decisions in the full file list.
    const uniqueSuggestions = matches => {
      const seen = new Set();
      return items.filter(item => {
        if (!matches(item)) return false;
        if (item.discovery.feedback_override || item.discovery.trims) return true;
        if (seen.has(item.sha256)) return false;
        seen.add(item.sha256);
        return true;
      });
    };
    const everyday = uniqueSuggestions(item => discoveryOf(item)?.picks.length && !confirmedHighlight(item));
    const content=[];
    if (everyday.length && everyday.length<items.length) content.push(['everyday','日常发现',everyday.length]);
    if (highlights.length) content.push(['highlight','有高光',highlights.length]);
    const personalCount = highlights.filter(personalHighlight).length;
    if (personalCount && personalCount < highlights.length) content.push(['personal','人物与回忆',personalCount]);
    const suggestions=byAdvice.map(([key,name,count])=>['retain-'+key,name,count]);
    const picker=node('select','video-filter');
    picker.setAttribute('aria-label','筛选视频');
    for (const [label,entries] of [['原片去留',choices],['内容',content],['保留建议',suggestions]]) {
      if (!entries.length) continue;
      const group=node('optgroup');
      group.label=label;
      for (const [key,name,count] of entries) group.append(new Option(key==='all'?name:name+' · '+count,key));
      picker.append(group);
    }
    if (![...picker.options].some(o=>o.value===filter)) filter='all';
    picker.value=filter;
    const show = key => {
      filter=key;
      draw();
      main.querySelector('.video-filter')?.focus({preventScroll:true});
    };
    picker.onchange=()=>show(picker.value);
    filters.append(picker,videoSearch());
    if (filter!=='all' || query) {
      filters.append(button('查看全部',()=>{ query=''; show('all'); },'video-show-all'));
    }
    const actions = node('div', 'video-actions');
    const copies = state.mixed ? [] : items.filter(canSaveCopy);
    const queued = state.mixed ? [] : items.filter(item => item.save_excerpts);
    const stale = queued.filter(item => !canSaveCopy(item));
    if (stale.length && state.status === 'review' && !state.round && !state.archive_active) {
      const warning = node('div', 'notice error video-queue-warning');
      warning.append(node('span', '', '有 ' + stale.length + ' 条已勾选的视频无法另存，请核对文件或取消这些勾选。'),
        button('仅取消失效项', () => update('queue', {ids:stale.map(item => item.id), checked:false}), 'video-queue-clear'));
      const details = node('details');
      details.append(node('summary', '', '查看失效项'), node('span', '', stale.map(item => item.name).join('、')));
      warning.append(details);
      main.append(warning);
    }
    if (copies.length) actions.append(queueCheckbox(copies, true));
    actions.append(videoTools(items));
    if (state.mixed) {
      if (locked) {
        actions.append(button('返回照片页', () => location.assign(deskUrl())));
      } else {
        const failed = items.filter(item => !item.analysis || item.preview_unavailable).length;
        if (failed) {
          main.append(node('p', 'notice error', `${failed} 段视频暂无可用预览，原片留在原位。请核对文件后重新生成预览。`));
          actions.append(button(state.speech_ready ? '重新生成预览并补转写' : '重新生成预览', () => update('prepare')));
        }
        actions.append(button('完成复核，返回照片页', () => update('done'), 'primary'));
      }
    } else if (state.status === 'review') {
      const submit = button('确认整理', () => confirm(rejected, queued), 'primary');
      submit.disabled = !!stale.length || (!rejected.length && !queued.length);
      actions.append(submit);
    } else {
      if (!organized) actions.append(button('继续整理', () => update('resume')));
      actions.append(button('还原本次视频整理', () => update('restore'), 'primary'));
    }
    controls.append(filters, actions);
    main.append(controls);
    const notes=[];
    if (copies.length && (query || filter!=='all')) notes.push('「另存全部精选」包含筛选外的视频');
    if (copies.some(i=>i.save_excerpts)) notes.push((state.mixed?'返回照片页确认整理后':'确认整理后')+'，勾选的精选会保存到「精选片段」');
    if (filter==='everyday') notes.push('仅显示未标记高光的精选，重复内容合并展示，手动修改的副本单列');
    if (filter==='review') notes.push('待确认的原片会留在原位');
    if (notes.length) main.append(node('p','video-filter-note',notes.join('。')+'。'));
    const unseen=items.filter(i=>canAnalyze(i) && !i.context?.reviewed && !i.visual_review && !discoveryOf(i) && !confirmedHighlight(i)).length;
    if (unseen) main.append(node('p','video-filter-note','还有 '+unseen+' 条视频待 AI 分析。'));
    const byId = new Map(items.map(item => [item.id, item]));
    const used = new Set(state.groups.flatMap(group => group.ids));
    const groups = [...state.groups,
      {kind: 'other', ids: items.filter(item => !used.has(item.id)).map(item => item.id)}];
    let shown = 0;
    for (const group of groups) {
      const visible = group.ids.map(id => byId.get(id)).filter(item => {
        if (!item || !matchesSearch(item)) return false;
        if (filter.startsWith('retain-')) return advice.get(item) === filter.slice(7);
        if (filter === 'everyday') return everyday.includes(item);
        if (filter === 'highlight') return highlights.includes(item);
        if (filter === 'personal') return highlights.includes(item) && personalHighlight(item);
        return filter === 'all' || statusOf(item) === filter;
      });
      if (visible.length === 0) continue;
      const wrapper = node('section', 'group');
      const heading = node('div', 'grouphead');
      heading.append(node('h2', '', group.label || {exact: '完全重复', similar: '相同事件 · 可比较', other: '独立事件'}[group.kind]),
                     node('small', '', visible.length + ' 段'));
      wrapper.append(heading, ...visible.map(card));
      main.append(wrapper);
      shown += visible.length;
    }
    if (query && shown) filters.append(node('span','video-match-count','找到 '+shown+' 条'));
    if (shown === 0) main.append(node('p', 'empty', '没有符合条件的视频。'));
  }

  const loadReview = () => stateRequest().then(result => {
    state = result;
    draw();
  }).catch(error => {
    main.replaceChildren(node('p', 'notice error', error.message));
  });
  if(eventDesk){
    window.eventVideo = {
      card, stopPreview, update, setState(view){state=view}, busy:()=>saving,
      setSearch(text){query = text.trim(); skimMeters.clear();},
      matchesSearch,
      audioTools() {
        const eligible = (state?.items || []).filter(canAnalyze);
        const pending = waitingSpeech(eligible);
        return {
          eligible: eligible.length,
          pending: state?.speech_ready ? pending.length : 0,
          transcribe: () => transcribe(pending),
          analyze: () => { if (!saving && eligible.length && !dialog.open) contextJob(eligible, true); },
        };
      },
    };
    return;
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) loadReview();
  });
  loadReview();
})();
