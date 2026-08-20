/* ============ 错题收集器 · IndexedDB 图片存储 ============ */
/* 题目图片体积较大，存 localStorage 容易超限，因此放入 IndexedDB，键为题目 id。 */

const DB = {
  _db: null,

  open() {
    return new Promise((resolve, reject) => {
      if (this._db) return resolve(this._db);
      if (!window.indexedDB) return reject(new Error("当前浏览器不支持 IndexedDB"));
      const req = indexedDB.open("wrongbook_images", 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("images")) {
          db.createObjectStore("images", { keyPath: "id" });
        }
      };
      req.onsuccess = (e) => { this._db = e.target.result; resolve(this._db); };
      req.onerror = (e) => reject(e.target.error || new Error("无法打开本地图片数据库"));
    });
  },

  async putImages(qid, images) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("images", "readwrite");
      tx.objectStore("images").put({ id: qid, images: images || [] });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("图片写入失败"));
    });
  },

  async getImages(qid) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const rq = db.transaction("images").objectStore("images").get(qid);
      rq.onsuccess = () => resolve((rq.result && rq.result.images) || []);
      rq.onerror = () => reject(rq.error);
    });
  },

  async deleteImages(qid) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("images", "readwrite");
      tx.objectStore("images").delete(qid);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async clearAll() {
    if (!this._db) return;
    return new Promise((resolve, reject) => {
      const tx = this._db.transaction("images", "readwrite");
      tx.objectStore("images").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
